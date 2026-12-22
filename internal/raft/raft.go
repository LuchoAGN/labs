// Package raft simula un clúster Raft completo de forma determinista.
//
// No usa relojes ni goroutines: el tiempo avanza con Step y todo el azar sale
// de una semilla. La misma semilla con las mismas acciones produce siempre la
// misma historia, y eso permite probar miles de escenarios de fallo.
package raft

import "math/rand/v2"

// Los tiempos se miden en ticks. La latencia debe ser mucho menor que el plazo
// de elección; si no, el clúster se pasaría la vida votando.
const (
	HeartbeatEvery = 50
	ElectionMin    = 150
	ElectionMax    = 300
	LatencyMin     = 12
	LatencyMax     = 28
	// MaxLog evita que una demo abierta durante horas crezca sin límite.
	MaxLog = 400

	nobody = -1
)

type Role int

const (
	Follower Role = iota
	Candidate
	Leader
)

// Entry es una escritura del registro replicado. Cmd vacío indica la entrada
// con la que un líder nuevo abre su mandato.
type Entry struct {
	Term int
	Cmd  string
}

type MsgType int

const (
	VoteRequest MsgType = iota
	VoteReply
	Append
	AppendReply
)

type Message struct {
	ID        int
	Type      MsgType
	From, To  int
	Term      int
	SentAt    int
	DeliverAt int

	// VoteRequest: última entrada del candidato. Append: entrada previa.
	LogIndex, LogTerm int
	Entries           []Entry
	Commit            int
	OK                bool
	// Match es, en AppendReply, hasta dónde coincide el registro.
	Match int
}

type EventKind int

const (
	EventElection EventKind = iota
	EventLeader
	EventStepDown
	EventCrash
	EventRestart
	EventSplit
	EventHeal
	EventCommit
)

type Event struct {
	At, Node, Term int
	Kind           EventKind
	Cmd            string
}

type Node struct {
	ID    int
	Alive bool
	Role  Role

	// Estado persistente: sobrevive a un apagón.
	Term     int
	VotedFor int
	Log      []Entry

	// Estado volátil.
	Commit        int // cuántas entradas están confirmadas
	Votes         []bool
	next, match   []int
	ElectionStart int
	ElectionAt    int
	heartbeatAt   int
}

type Cluster struct {
	Now      int
	Nodes    []*Node
	Inflight []Message
	Events   []Event

	side     []bool
	split    bool
	rng      *rand.Rand
	nextID   int
	reported int // confirmaciones ya anunciadas
}

func New(size int, seed uint64) *Cluster {
	c := &Cluster{
		rng:  rand.New(rand.NewPCG(seed, seed^0x9e3779b97f4a7c15)),
		side: make([]bool, size),
	}
	for id := range size {
		n := &Node{ID: id, Alive: true, VotedFor: nobody}
		c.Nodes = append(c.Nodes, n)
		c.resetElection(n)
	}
	return c
}

// Quorum es la mayoría del clúster entero, no solo de los nodos encendidos.
func (c *Cluster) Quorum() int { return len(c.Nodes)/2 + 1 }

func (c *Cluster) Split() bool { return c.split }

func (c *Cluster) Side(id int) bool { return c.side[id] }

// Connected indica si dos nodos pueden hablarse a través de la red.
func (c *Cluster) Connected(a, b int) bool {
	return !c.split || c.side[a] == c.side[b]
}

// Leader devuelve el líder encendido con el mandato más alto, o nil. Durante
// una partición puede existir otro anterior que aún no sabe que fue reemplazado.
func (c *Cluster) Leader() *Node {
	var best *Node
	for _, n := range c.Nodes {
		if n.Alive && n.Role == Leader && (best == nil || n.Term > best.Term) {
			best = n
		}
	}
	return best
}

// Step avanza un tick: entrega los mensajes que llegan y vence los plazos.
func (c *Cluster) Step() {
	c.Now++

	pending := c.Inflight
	c.Inflight = nil
	for _, m := range pending {
		switch {
		case m.DeliverAt > c.Now:
			c.Inflight = append(c.Inflight, m)
		case c.Nodes[m.To].Alive && c.Connected(m.From, m.To):
			c.deliver(m)
		}
	}

	for _, n := range c.Nodes {
		if !n.Alive {
			continue
		}
		if n.Role == Leader {
			if c.Now >= n.heartbeatAt {
				c.broadcastAppend(n)
			}
		} else if c.Now >= n.ElectionAt {
			c.startElection(n)
		}
	}
}

// Propose escribe un dato a través de un líder. Que se acepte no significa que
// quede confirmado: para eso debe copiarse en una mayoría.
func (c *Cluster) Propose(id int, cmd string) bool {
	n := c.Nodes[id]
	if !n.Alive || n.Role != Leader || cmd == "" || len(n.Log) >= MaxLog {
		return false
	}
	n.Log = append(n.Log, Entry{Term: n.Term, Cmd: cmd})
	n.match[n.ID] = len(n.Log)
	c.advanceCommit(n)
	c.broadcastAppend(n)
	return true
}

// Crash apaga un nodo. Conserva mandato, voto y registro, como si estuvieran
// en disco.
func (c *Cluster) Crash(id int) {
	n := c.Nodes[id]
	if !n.Alive {
		return
	}
	n.Alive = false
	n.Role = Follower
	n.Commit = 0
	n.Votes, n.next, n.match = nil, nil, nil
	c.emit(EventCrash, n, "")
}

func (c *Cluster) Restart(id int) {
	n := c.Nodes[id]
	if n.Alive {
		return
	}
	n.Alive = true
	c.resetElection(n)
	c.emit(EventRestart, n, "")
}

// Partition corta la red en dos: los nodos indicados quedan aislados del resto.
func (c *Cluster) Partition(isolated ...int) {
	clear(c.side)
	for _, id := range isolated {
		c.side[id] = true
	}
	c.split = true
	c.Events = append(c.Events, Event{At: c.Now, Kind: EventSplit, Node: nobody})
}

func (c *Cluster) Heal() {
	if !c.split {
		return
	}
	c.split = false
	clear(c.side)
	c.Events = append(c.Events, Event{At: c.Now, Kind: EventHeal, Node: nobody})
}

// DrainEvents entrega los eventos acumulados y vacía la lista.
func (c *Cluster) DrainEvents() []Event {
	ev := c.Events
	c.Events = nil
	return ev
}

func (c *Cluster) emit(kind EventKind, n *Node, cmd string) {
	c.Events = append(c.Events, Event{At: c.Now, Kind: kind, Node: n.ID, Term: n.Term, Cmd: cmd})
}

func (c *Cluster) between(lo, hi int) int { return lo + c.rng.IntN(hi-lo+1) }

func (c *Cluster) resetElection(n *Node) {
	n.ElectionStart = c.Now
	n.ElectionAt = c.Now + c.between(ElectionMin, ElectionMax)
}

func (c *Cluster) send(from *Node, to int, m Message) {
	c.nextID++
	m.ID, m.From, m.To, m.Term = c.nextID, from.ID, to, from.Term
	m.SentAt, m.DeliverAt = c.Now, c.Now+c.between(LatencyMin, LatencyMax)
	c.Inflight = append(c.Inflight, m)
}

func lastLog(n *Node) (index, term int) {
	if len(n.Log) == 0 {
		return 0, 0
	}
	return len(n.Log), n.Log[len(n.Log)-1].Term
}

func (c *Cluster) startElection(n *Node) {
	n.Role = Candidate
	n.Term++
	n.VotedFor = n.ID
	n.Votes = make([]bool, len(c.Nodes))
	n.Votes[n.ID] = true
	c.resetElection(n)
	c.emit(EventElection, n, "")

	index, term := lastLog(n)
	for _, p := range c.Nodes {
		if p.ID != n.ID {
			c.send(n, p.ID, Message{Type: VoteRequest, LogIndex: index, LogTerm: term})
		}
	}
	c.countVotes(n)
}

func (c *Cluster) countVotes(n *Node) {
	votes := 0
	for _, ok := range n.Votes {
		if ok {
			votes++
		}
	}
	if votes >= c.Quorum() {
		c.becomeLeader(n)
	}
}

func (c *Cluster) becomeLeader(n *Node) {
	n.Role = Leader
	n.next = make([]int, len(c.Nodes))
	n.match = make([]int, len(c.Nodes))
	for i := range n.next {
		n.next[i] = len(n.Log)
	}
	// Un líder solo puede confirmar entradas de su propio mandato. Esta entrada
	// vacía le permite confirmar enseguida las que heredó.
	n.Log = append(n.Log, Entry{Term: n.Term})
	n.match[n.ID] = len(n.Log)
	c.emit(EventLeader, n, "")
	c.advanceCommit(n)
	c.broadcastAppend(n)
}

func (c *Cluster) broadcastAppend(n *Node) {
	n.heartbeatAt = c.Now + HeartbeatEvery
	for _, p := range c.Nodes {
		if p.ID != n.ID {
			c.sendAppend(n, p.ID)
		}
	}
}

func (c *Cluster) sendAppend(n *Node, to int) {
	prev := n.next[to]
	term := 0
	if prev > 0 {
		term = n.Log[prev-1].Term
	}
	c.send(n, to, Message{
		Type: Append, LogIndex: prev, LogTerm: term, Commit: n.Commit,
		// Copia: el registro del líder puede cambiar mientras el mensaje viaja.
		Entries: append([]Entry(nil), n.Log[prev:]...),
	})
}

// observeTerm obliga a ceder a quien descubre un mandato más nuevo.
func (c *Cluster) observeTerm(n *Node, term int) {
	if term <= n.Term {
		return
	}
	wasLeader := n.Role == Leader
	n.Term = term
	n.VotedFor = nobody
	n.Role = Follower
	n.Votes = nil
	if wasLeader {
		c.resetElection(n)
		c.emit(EventStepDown, n, "")
	}
}

func (c *Cluster) deliver(m Message) {
	n := c.Nodes[m.To]
	c.observeTerm(n, m.Term)

	switch m.Type {
	case VoteRequest:
		index, term := lastLog(n)
		// Nadie vota por quien tenga un registro más atrasado que el suyo.
		upToDate := m.LogTerm > term || (m.LogTerm == term && m.LogIndex >= index)
		ok := m.Term == n.Term && upToDate && (n.VotedFor == nobody || n.VotedFor == m.From)
		if ok {
			n.VotedFor = m.From
			c.resetElection(n)
		}
		c.send(n, m.From, Message{Type: VoteReply, OK: ok})

	case VoteReply:
		if n.Role == Candidate && m.Term == n.Term && m.OK {
			n.Votes[m.From] = true
			c.countVotes(n)
		}

	case Append:
		c.handleAppend(n, m)

	case AppendReply:
		if n.Role != Leader || m.Term != n.Term {
			return
		}
		if m.OK {
			// max: una respuesta vieja que llega tarde no debe hacer retroceder.
			n.match[m.From] = max(n.match[m.From], m.Match)
			n.next[m.From] = max(n.next[m.From], n.match[m.From])
			c.advanceCommit(n)
			return
		}
		n.next[m.From] = max(n.match[m.From], min(m.Match, n.next[m.From]-1))
		c.sendAppend(n, m.From)
	}
}

func (c *Cluster) handleAppend(n *Node, m Message) {
	if m.Term < n.Term {
		c.send(n, m.From, Message{Type: AppendReply})
		return
	}
	n.Role = Follower
	n.Votes = nil
	c.resetElection(n)

	if m.LogIndex > len(n.Log) || (m.LogIndex > 0 && n.Log[m.LogIndex-1].Term != m.LogTerm) {
		hint := min(len(n.Log), m.LogIndex-1)
		c.send(n, m.From, Message{Type: AppendReply, Match: hint})
		return
	}

	for i, e := range m.Entries {
		at := m.LogIndex + i
		if at < len(n.Log) {
			if n.Log[at].Term == e.Term {
				continue
			}
			// Conflicto: el líder manda y el resto del registro se descarta.
			n.Log = n.Log[:at]
		}
		n.Log = append(n.Log, e)
	}

	match := m.LogIndex + len(m.Entries)
	n.Commit = max(n.Commit, min(m.Commit, match))
	c.send(n, m.From, Message{Type: AppendReply, OK: true, Match: match})
}

func (c *Cluster) advanceCommit(n *Node) {
	for index := len(n.Log); index > n.Commit && n.Log[index-1].Term == n.Term; index-- {
		copies := 0
		for _, m := range n.match {
			if m >= index {
				copies++
			}
		}
		if copies < c.Quorum() {
			continue
		}
		n.Commit = index
		for ; c.reported < index; c.reported++ {
			if cmd := n.Log[c.reported].Cmd; cmd != "" {
				c.emit(EventCommit, n, cmd)
			}
		}
		return
	}
}
