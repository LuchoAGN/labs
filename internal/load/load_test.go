package load

import (
	"reflect"
	"testing"
)

const calm, peak = 120, 700

func seconds(s *Sim, n int) []Sample {
	for range n * 1000 / StepMs {
		s.Step()
	}
	return s.DrainSamples()
}

// wave mide qué parte de una oleada de 6 segundos se atiende y cuántas
// respuestas correctas por segundo da la API cuando ya pasó.
func wave(d Defenses) (served float64, after int) {
	s := New(1)
	s.Defenses = d
	s.Traffic = calm
	seconds(s, 5)

	s.Traffic = peak
	during := seconds(s, 6)
	s.Traffic = calm
	during = append(during, seconds(s, 9)...)
	ok, fresh := 0, 0
	for _, x := range during {
		ok += x.OK
		fresh += x.Arrived - x.Retried
	}

	seconds(s, 30)
	for _, x := range seconds(s, 10) {
		after += x.OK
	}
	return float64(ok) / float64(fresh), after / 10
}

func TestConPocoTraficoNadieEspera(t *testing.T) {
	s := New(1)
	for _, x := range seconds(s, 20) {
		if x.TimedOut+x.Rejected > 0 || x.P95 > 250 {
			t.Fatalf("segundo %d: %+v", x.Second, x)
		}
	}
}

func TestSinDefensasNoSeRecupera(t *testing.T) {
	if _, after := wave(Defenses{Servers: 1}); after > calm/10 {
		t.Errorf("se esperaba que siguiera caída, atiende %d por segundo", after)
	}
}

func TestMasServidoresNoArreglanLaBaseDeDatos(t *testing.T) {
	if _, after := wave(Defenses{Servers: MaxServers}); after > calm/10 {
		t.Errorf("con %d servidores atiende %d por segundo", MaxServers, after)
	}
}

func TestCadaDefensaPermiteRecuperarse(t *testing.T) {
	for name, d := range map[string]Defenses{
		"cola acotada": {Servers: 1, BoundedQueue: true},
		"límite":       {Servers: 1, RateLimit: true},
	} {
		if _, after := wave(d); after < calm*8/10 {
			t.Errorf("%s: solo atiende %d por segundo tras la oleada", name, after)
		}
	}
}

func TestEsperarEntreReintentosSalvaPeticiones(t *testing.T) {
	without, _ := wave(Defenses{Servers: 1, BoundedQueue: true})
	with, _ := wave(Defenses{Servers: 1, BoundedQueue: true, Backoff: true})
	if with < without+0.05 {
		t.Errorf("sin espera %.2f, con espera %.2f", without, with)
	}
}

func TestCacheConServidoresAguantaLaOleada(t *testing.T) {
	if served, _ := wave(Defenses{Servers: 3, Cache: true}); served < 0.99 {
		t.Errorf("atendió %.2f de la oleada", served)
	}
}

func TestLaColaAcotadaRespetaSuLimite(t *testing.T) {
	s := New(3)
	s.Defenses = Defenses{Servers: 2, BoundedQueue: true}
	s.Traffic = 1500
	for range 2000 {
		s.Step()
		if s.Waiting() > 2*queueLimit {
			t.Fatalf("%d peticiones en cola", s.Waiting())
		}
	}
}

func TestNuncaSuperaLaCapacidad(t *testing.T) {
	s := New(4)
	s.Defenses = Defenses{Servers: 3, Cache: true}
	s.Traffic = 1500
	for range 2000 {
		s.Step()
		if used, total := s.Busy(); used > total {
			t.Fatalf("%d turnos ocupados de %d", used, total)
		}
		if used, total := s.Database(); used > total {
			t.Fatalf("%d conexiones ocupadas de %d", used, total)
		}
		if s.Waiting() > maxWaiting || len(s.retries) > maxWaiting {
			t.Fatal("la simulación crece sin límite")
		}
	}
}

func TestMismaSemillaMismoResultado(t *testing.T) {
	play := func() []Sample {
		s := New(9)
		s.Traffic = 400
		return seconds(s, 15)
	}
	if !reflect.DeepEqual(play(), play()) {
		t.Error("la simulación no es determinista")
	}
}

func TestPercentile(t *testing.T) {
	values := []int{40, 10, 30, 20}
	for q, want := range map[float64]int{0.5: 20, 0.95: 40, 0.01: 10} {
		if got := percentile(values, q); got != want {
			t.Errorf("percentil %v = %d, se esperaba %d", q, got, want)
		}
	}
	if percentile(nil, 0.5) != 0 {
		t.Error("sin datos debe dar 0")
	}
	if values[0] != 40 {
		t.Error("modificó los datos de entrada")
	}
}
