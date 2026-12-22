package raft

import (
	"fmt"
	"math/rand/v2"
	"reflect"
	"testing"
)

func run(c *Cluster, ticks int) {
	for range ticks {
		c.Step()
	}
}

func waitLeader(t *testing.T, c *Cluster) *Node {
	t.Helper()
	for range 5000 {
		c.Step()
		if l := c.Leader(); l != nil {
			return l
		}
	}
	t.Fatal("no se eligió líder")
	return nil
}

func committed(n *Node) []string {
	var out []string
	for _, e := range n.Log[:n.Commit] {
		if e.Cmd != "" {
			out = append(out, e.Cmd)
		}
	}
	return out
}

func TestEligeUnLiderYReplica(t *testing.T) {
	c := New(5, 1)
	l := waitLeader(t, c)
	if !c.Propose(l.ID, "a") {
		t.Fatal("el líder rechazó la escritura")
	}
	run(c, 300)
	for _, n := range c.Nodes {
		if got := committed(n); !reflect.DeepEqual(got, []string{"a"}) {
			t.Errorf("nodo %d confirmó %v", n.ID, got)
		}
	}
}

func TestSoloElLiderAceptaEscrituras(t *testing.T) {
	c := New(5, 2)
	l := waitLeader(t, c)
	for _, n := range c.Nodes {
		if n != l && c.Propose(n.ID, "x") {
			t.Errorf("el nodo %d aceptó una escritura sin ser líder", n.ID)
		}
	}
	if c.Propose(l.ID, "") {
		t.Error("aceptó una escritura vacía")
	}
}

func TestReemplazaAlLiderCaidoSinPerderDatos(t *testing.T) {
	c := New(5, 3)
	old := waitLeader(t, c)
	c.Propose(old.ID, "a")
	run(c, 200)
	c.Crash(old.ID)

	l := waitLeader(t, c)
	if l == old || l.Term <= old.Term {
		t.Fatalf("líder inesperado: nodo %d, mandato %d", l.ID, l.Term)
	}
	c.Propose(l.ID, "b")
	run(c, 200)
	c.Restart(old.ID)
	run(c, 600)
	if got := committed(old); !reflect.DeepEqual(got, []string{"a", "b"}) {
		t.Errorf("el nodo que volvió confirmó %v", got)
	}
}

func TestSinMayoriaNoHayConfirmacion(t *testing.T) {
	c := New(5, 4)
	l := waitLeader(t, c)
	run(c, 200)
	down := 0
	for _, n := range c.Nodes {
		if n != l && down < 3 {
			c.Crash(n.ID)
			down++
		}
	}
	c.Propose(l.ID, "a")
	run(c, 3000)
	if got := committed(l); len(got) != 0 {
		t.Errorf("confirmó %v con 2 de 5 nodos", got)
	}
}

func TestParticionDescartaLoNoConfirmado(t *testing.T) {
	c := New(5, 5)
	old := waitLeader(t, c)
	run(c, 200)
	c.Partition(old.ID, (old.ID+1)%5)
	c.Propose(old.ID, "perdido")
	run(c, 1500)

	l := c.Leader()
	if l == nil || l == old {
		t.Fatal("la mayoría no eligió un líder propio")
	}
	if old.Role != Leader {
		t.Error("el líder aislado debería seguir creyéndose líder")
	}
	c.Propose(l.ID, "bueno")
	run(c, 300)
	c.Heal()
	run(c, 1500)
	for _, n := range c.Nodes {
		if got := committed(n); !reflect.DeepEqual(got, []string{"bueno"}) {
			t.Errorf("nodo %d confirmó %v", n.ID, got)
		}
	}
}

// Figura 8 del artículo de Raft: una entrada heredada no se da por confirmada
// solo porque esté en una mayoría; otro líder todavía podría reemplazarla.
func TestNoConfirmaDirectamenteEntradasHeredadas(t *testing.T) {
	c := New(5, 7)
	n := c.Nodes[0]
	n.Role, n.Term = Leader, 4
	n.Log = []Entry{{Term: 2, Cmd: "heredada"}, {Term: 4}}

	n.match = []int{2, 1, 1, 0, 0}
	c.advanceCommit(n)
	if n.Commit != 0 {
		t.Fatalf("confirmó %d entradas de un mandato anterior", n.Commit)
	}

	n.match = []int{2, 2, 2, 0, 0}
	c.advanceCommit(n)
	if n.Commit != 2 {
		t.Fatalf("debía confirmar 2 entradas, confirmó %d", n.Commit)
	}
}

func TestMismaSemillaMismaHistoria(t *testing.T) {
	history := func() string {
		c := New(5, 99)
		run(c, 1000)
		if l := c.Leader(); l != nil {
			c.Propose(l.ID, "a")
			run(c, 100)
			c.Crash(l.ID)
		}
		run(c, 2000)
		return fmt.Sprint(c.Events, c.Inflight)
	}
	if history() != history() {
		t.Error("la simulación no es determinista")
	}
}

func TestElRegistroTieneLimite(t *testing.T) {
	c := New(3, 6)
	l := waitLeader(t, c)
	for range MaxLog * 2 {
		c.Propose(l.ID, "x")
	}
	if len(l.Log) > MaxLog {
		t.Errorf("el registro creció hasta %d", len(l.Log))
	}
}

// TestCaos comprueba las garantías de Raft mientras se caen nodos, vuelven y
// se corta la red al azar.
func TestCaos(t *testing.T) {
	seeds := 3000
	if testing.Short() {
		seeds = 50
	}
	for seed := range seeds {
		t.Run(fmt.Sprint(seed), func(t *testing.T) {
			t.Parallel()
			chaos(t, uint64(seed))
		})
	}
}

func chaos(t *testing.T, seed uint64) {
	size := 3 + 2*int(seed%2)
	c := New(size, seed)
	dice := rand.New(rand.NewPCG(seed, 7))
	leaders := map[int]int{} // mandato -> líder
	var truth []Entry        // todo lo confirmado alguna vez
	var since []int          // mandato en el que se confirmó cada entrada
	writes := 0

	check := func() {
		for _, n := range c.Nodes {
			if n.Alive && n.Role == Leader {
				if prev, ok := leaders[n.Term]; ok && prev != n.ID {
					t.Fatalf("tick %d: dos líderes en el mandato %d: %d y %d", c.Now, n.Term, prev, n.ID)
				}
				leaders[n.Term] = n.ID
			}
			for i, e := range n.Log[:n.Commit] {
				if i == len(truth) {
					truth = append(truth, e)
					since = append(since, n.Term)
				} else if truth[i] != e {
					t.Fatalf("tick %d: el nodo %d confirmó %v en %d, antes era %v", c.Now, n.ID, e, i, truth[i])
				}
			}
		}
		// Todo líder conserva lo confirmado hasta su mandato. Uno anterior que
		// quedó aislado puede no tenerlo: Raft no se lo exige.
		for _, l := range c.Nodes {
			if !l.Alive || l.Role != Leader {
				continue
			}
			for i, e := range truth {
				if since[i] > l.Term {
					break
				}
				if i >= len(l.Log) || l.Log[i] != e {
					t.Fatalf("tick %d: el líder %d (mandato %d) no conserva la entrada %d", c.Now, l.ID, l.Term, i)
				}
			}
		}
	}

	for range 6000 {
		c.Step()
		switch p := dice.IntN(1000); {
		case p < 4:
			c.Crash(dice.IntN(size))
		case p < 9:
			c.Restart(dice.IntN(size))
		case p < 11:
			c.Partition(dice.IntN(size), dice.IntN(size))
		case p < 13:
			c.Heal()
		case p < 28:
			// Cualquier líder, incluso uno aislado que aún no sabe que cayó.
			id := dice.IntN(size)
			if c.Propose(id, fmt.Sprint(writes)) {
				writes++
			}
		}
		check()
	}

	// Con todo reparado, el clúster debe volver a ponerse de acuerdo.
	c.Heal()
	for id := range size {
		c.Restart(id)
	}
	run(c, 3000)
	check()
	l := c.Leader()
	if l == nil {
		t.Fatal("no se recuperó tras reparar la red")
	}
	for _, n := range c.Nodes {
		if !reflect.DeepEqual(n.Log, l.Log) || n.Commit != len(l.Log) {
			t.Fatalf("el nodo %d no convergió con el líder", n.ID)
		}
	}
}
