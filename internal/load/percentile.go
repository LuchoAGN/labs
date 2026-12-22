package load

import (
	"math"
	"slices"
)

// percentile usa el método del rango más cercano y no modifica los datos.
func percentile(values []int, q float64) int {
	if len(values) == 0 {
		return 0
	}
	sorted := slices.Sorted(slices.Values(values))
	return sorted[max(0, int(math.Ceil(q*float64(len(sorted))))-1)]
}
