// Package load simula una API bajo carga: servidores con capacidad limitada, una
// base de datos detrás y las defensas habituales. Es determinista: la misma
// semilla con las mismas acciones produce siempre el mismo resultado.
package load

import (
	"math"
	"math/rand/v2"
)

// El tiempo avanza en pasos de 10 ms simulados.
const (
	StepMs    = 10
	TimeoutMs = 2000 // el cliente se cansa de esperar

	slotsPerServer = 40  // peticiones simultáneas por servidor
	cpuMs          = 20  // trabajo propio de la API
	dbSlots        = 50  // conexiones a la base de datos
	dbMs           = 90  // consulta con la base de datos tranquila
	dbSlowdown     = 1.6 // cuánto se degrada la consulta con todo ocupado
	cacheMs        = 4
	cacheHit       = 0.8
	limitPerServer = 200 // peticiones por segundo que admite el límite
	queueLimit     = 60  // espera máxima por servidor con cola acotada
	maxRetries     = 3
	backoffMs      = 400
	maxWaiting     = 20000 // tope de memoria de la simulación

	MaxServers = 6
)

// Defenses son las decisiones que toma quien usa la simulación.
type Defenses struct {
	Servers      int
	Cache        bool
	RateLimit    bool
	BoundedQueue bool
	Backoff      bool
}

type phase int

const (
	atCPU phase = iota
	waitingDB
	atDB
)

type request struct {
	born    int // cuándo llegó este intento
	retries int
	until   int
	phase   phase
	cached  bool // la respuesta está en caché
	gone    bool // el cliente ya se fue, pero el trabajo continúa
}

type retry struct{ at, retries int }

// Sample resume un segundo simulado.
type Sample struct {
	Second   int
	Arrived  int // incluye reintentos
	Retried  int
	OK       int
	Rejected int // respondidas rápido con 429 o 503
	TimedOut int
	P50, P95 int // latencia de las respuestas correctas, en ms
}

type Sim struct {
	Now      int
	Traffic  int // peticiones nuevas por segundo
	Defenses Defenses

	rng     *rand.Rand
	waiting []request // sin turno en un servidor
	active  []request // ocupan un turno
	retries []retry
	tokens  float64
	current Sample
	lat     []int
	history []Sample
}

func New(seed uint64) *Sim {
	return &Sim{
		Traffic:  100,
		Defenses: Defenses{Servers: 1},
		rng:      rand.New(rand.NewPCG(seed, seed^0x9e3779b97f4a7c15)),
	}
}

// Waiting es cuántas peticiones esperan turno.
func (s *Sim) Waiting() int { return len(s.waiting) }

// Busy devuelve los turnos ocupados y los disponibles.
func (s *Sim) Busy() (used, total int) {
	return len(s.active), s.Defenses.Servers * slotsPerServer
}

// Wasted cuenta los turnos ocupados por clientes que ya se fueron.
func (s *Sim) Wasted() int {
	n := 0
	for _, r := range s.active {
		if r.gone {
			n++
		}
	}
	return n
}

// Database devuelve las conexiones ocupadas y el máximo.
func (s *Sim) Database() (used, total int) {
	for _, r := range s.active {
		if r.phase == atDB {
			used++
		}
	}
	return used, dbSlots
}

// DrainSamples entrega los segundos terminados desde la última llamada.
func (s *Sim) DrainSamples() []Sample {
	h := s.history
	s.history = nil
	return h
}

// Step avanza 10 ms simulados.
func (s *Sim) Step() {
	s.Now += StepMs
	s.refillTokens()
	s.work()
	s.expire()
	s.arrivals()
	s.admit()
	if s.Now%1000 == 0 {
		s.closeSecond()
	}
}

func (s *Sim) refillTokens() {
	perSecond := float64(s.Defenses.Servers * limitPerServer)
	// Se permite una ráfaga de una décima de segundo.
	s.tokens = min(s.tokens+perSecond*StepMs/1000, perSecond/10)
}

func (s *Sim) arrivals() {
	for range s.poisson(float64(s.Traffic) * StepMs / 1000) {
		s.receive(0)
	}
	later := s.retries[:0]
	due := []int{}
	for _, r := range s.retries {
		if r.at <= s.Now {
			due = append(due, r.retries)
		} else {
			later = append(later, r)
		}
	}
	s.retries = later
	for _, n := range due {
		s.current.Retried++
		s.receive(n)
	}
}

func (s *Sim) receive(retries int) {
	s.current.Arrived++
	if s.Defenses.RateLimit {
		if s.tokens < 1 {
			s.reject(retries)
			return
		}
		s.tokens--
	}
	limit := maxWaiting
	if s.Defenses.BoundedQueue {
		limit = s.Defenses.Servers * queueLimit
	}
	if len(s.waiting) >= limit {
		s.reject(retries)
		return
	}
	s.waiting = append(s.waiting, request{born: s.Now, retries: retries})
}

func (s *Sim) reject(retries int) {
	s.current.Rejected++
	s.scheduleRetry(retries)
}

// scheduleRetry imita al cliente que insiste. Sin espera progresiva vuelve
// enseguida y multiplica la carga justo cuando menos conviene.
func (s *Sim) scheduleRetry(retries int) {
	if retries >= maxRetries || len(s.retries) >= maxWaiting {
		return
	}
	wait := 50 + s.rng.IntN(100)
	if s.Defenses.Backoff {
		base := backoffMs << retries
		wait = base + s.rng.IntN(base*2)
	}
	s.retries = append(s.retries, retry{at: s.Now + wait, retries: retries + 1})
}

// expire atiende a los clientes que agotaron su espera.
func (s *Sim) expire() {
	kept := s.waiting[:0]
	for _, r := range s.waiting {
		if s.Now-r.born >= TimeoutMs {
			s.timeout(&r)
			// Una cola acotada también descarta lo vencido. Sin ella, el
			// servidor hará el trabajo aunque ya nadie espere la respuesta.
			if s.Defenses.BoundedQueue {
				continue
			}
		}
		kept = append(kept, r)
	}
	s.waiting = kept
	for i := range s.active {
		if r := &s.active[i]; s.Now-r.born >= TimeoutMs {
			s.timeout(r)
		}
	}
}

func (s *Sim) timeout(r *request) {
	if r.gone {
		return
	}
	r.gone = true
	s.current.TimedOut++
	s.scheduleRetry(r.retries)
}

func (s *Sim) admit() {
	_, slots := s.Busy()
	n := min(len(s.waiting), max(0, slots-len(s.active)))
	for _, r := range s.waiting[:n] {
		r.phase = atCPU
		r.until = s.Now + s.around(cpuMs)
		r.cached = s.Defenses.Cache && s.rng.Float64() < cacheHit
		if r.cached {
			r.until += cacheMs
		}
		s.active = append(s.active, r)
	}
	s.waiting = append(s.waiting[:0], s.waiting[n:]...)
}

func (s *Sim) work() {
	inDB, _ := s.Database()
	kept := s.active[:0]
	for _, r := range s.active {
		done := false
		switch r.phase {
		case atCPU:
			if s.Now < r.until {
				break
			}
			if r.cached {
				done = true // no toca la base de datos
				break
			}
			r.phase = waitingDB
		case atDB:
			if s.Now >= r.until {
				done = true
				inDB--
			}
		}
		if r.phase == waitingDB && inDB < dbSlots {
			// Cuanto más ocupada la base de datos, más tarda cada consulta.
			load := float64(inDB) / dbSlots
			r.phase = atDB
			r.until = s.Now + s.around(int(dbMs*(1+dbSlowdown*load*load)))
			inDB++
		}
		if !done {
			kept = append(kept, r)
			continue
		}
		if !r.gone {
			s.current.OK++
			s.lat = append(s.lat, s.Now-r.born)
		}
	}
	s.active = kept
}

func (s *Sim) closeSecond() {
	s.current.Second = s.Now / 1000
	s.current.P50 = percentile(s.lat, 0.50)
	s.current.P95 = percentile(s.lat, 0.95)
	s.history = append(s.history, s.current)
	s.current = Sample{}
	s.lat = s.lat[:0]
}

// around varía una duración un 30 % para que no todo termine a la vez.
func (s *Sim) around(ms int) int {
	return max(1, int(float64(ms)*(0.7+0.6*s.rng.Float64())))
}

func (s *Sim) poisson(mean float64) int {
	limit, n, p := math.Exp(-mean), 0, s.rng.Float64()
	for p > limit {
		n++
		p *= s.rng.Float64()
	}
	return n
}
