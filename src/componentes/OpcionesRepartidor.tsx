import type { Repartidor } from '../lib/tipos'
import { repartidoresParaElegir } from '../lib/reglas'

/**
 * Las opciones de un selector de repartidor.
 *
 * Vive aparte porque son tres las pantallas que lo muestran —la lista del día,
 * la asignación en lote y el formulario de la orden— y las tres tienen que
 * ofrecer exactamente lo mismo: si una esconde a alguien que las otras muestran,
 * la misma orden se ve distinta según desde dónde se mire.
 *
 * Los dados de baja van en su propio grupo al final. Siguen estando porque una
 * carrera vieja puede ser suya, y corregirla no debería obligar a reactivar a la
 * persona y acordarse de volver a desactivarla después.
 */
export function OpcionesRepartidor({ repartidores }: { repartidores: Repartidor[] }) {
  const { activos, inactivos } = repartidoresParaElegir(repartidores)

  return (
    <>
      {activos.map((r) => (
        <option key={r.id} value={r.id}>
          {r.nombre}
        </option>
      ))}
      {inactivos.length > 0 && (
        <optgroup label="Dados de baja">
          {inactivos.map((r) => (
            <option key={r.id} value={r.id}>
              {r.nombre}
            </option>
          ))}
        </optgroup>
      )}
    </>
  )
}
