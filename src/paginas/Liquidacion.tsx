import { Fragment, useMemo, useState } from 'react'
import { useSesion } from '../contexto/Sesion'
import { useOrdenesRango } from '../hooks/useOrdenes'
import { etiquetaDeCobro, formatearFecha, formatearUSD, monedaDePagoRepartidor } from '../lib/reglas'
import {
  consolidarLiquidacion,
  desglosePagoRepartidor,
  exportarLiquidacion,
  hayMargenDeDelivery,
  liquidacionDesdeOrdenes,
  type DesglosePagoRepartidor,
} from '../lib/exportar'
import type { OrdenDetalle } from '../lib/tipos'
import { Alerta, Boton, Cargando, ContenedorTabla, Dato, Entrada, Tarjeta, Vacio } from '../componentes/UI'

/**
 * Celda de una columna por moneda: el monto en dólares arriba y cuántas
 * carreras lo componen debajo.
 *
 * El monto es lo que se paga, así que va primero; el conteo está para que el
 * repartidor pueda cotejarlo contra sus carreras.
 */
function CeldaMoneda({ carreras, pagar }: { carreras: number; pagar: number }) {
  if (carreras === 0) return <td className="py-2.5 pr-3 text-right text-slate-400">—</td>
  return (
    <td className="py-2.5 pr-3 text-right tabular-nums">
      <div className="font-semibold text-slate-800">{formatearUSD(pagar)}</div>
      <div className="text-xs font-normal text-slate-500">
        {carreras} carrera{carreras === 1 ? '' : 's'}
      </div>
    </td>
  )
}

/**
 * Las carreras de un repartidor, desplegadas debajo de su fila.
 *
 * Es lo que hace falta cuando alguien reclama que le falta una carrera: en vez
 * de bajar el Excel, se abre el nombre y ahí están, una por una, con la
 * referencia con la que se coteja.
 */
function DetalleCarreras({ carreras, mostrarFecha }: { carreras: OrdenDetalle[]; mostrarFecha: boolean }) {
  if (carreras.length === 0) {
    return <p className="py-3 text-sm text-slate-500">No tiene carreras en este rango.</p>
  }

  return (
    <table className="w-full min-w-[38rem] text-sm">
      <thead>
        <tr className="border-b border-slate-300 text-left text-xs uppercase tracking-wide text-slate-500">
          {mostrarFecha && <th className="py-1.5 pr-3">Fecha</th>}
          <th className="py-1.5 pr-3">Factura</th>
          <th className="py-1.5 pr-3">Cliente</th>
          <th className="py-1.5 pr-3">Zona</th>
          <th className="py-1.5 pr-3">Cobrado en</th>
          <th className="py-1.5 pr-3 text-right">En $ (efectivo)</th>
          <th className="py-1.5 text-right">En $ (en Bs)</th>
        </tr>
      </thead>
      <tbody>
        {carreras.map((o) => {
          const pagaEnEfectivo = monedaDePagoRepartidor(o) === 'USD'
          return (
            <tr key={o.id} className="border-b border-slate-200/70 last:border-0">
              {mostrarFecha && (
                <td className="py-1.5 pr-3 whitespace-nowrap text-slate-600">{formatearFecha(o.fecha_operativa)}</td>
              )}
              <td className="py-1.5 pr-3 font-semibold tabular-nums">
                {o.numero_factura}
                {/* La referencia debajo: es con lo que se coteja contra el banco
                    cuando el reclamo es sobre una carrera puntual. */}
                <div className="text-xs font-normal text-slate-500">{o.referencias ?? '—'}</div>
              </td>
              <td className="py-1.5 pr-3">{o.cliente_nombre}</td>
              <td className="py-1.5 pr-3 text-slate-600">{o.zona}</td>
              <td className="py-1.5 pr-3 text-slate-600">{etiquetaDeCobro(o)}</td>
              <td className="py-1.5 pr-3 text-right font-semibold tabular-nums">
                {pagaEnEfectivo ? formatearUSD(o.pago_repartidor_usd) : <span className="font-normal text-slate-400">—</span>}
              </td>
              <td className="py-1.5 text-right font-semibold tabular-nums">
                {pagaEnEfectivo ? <span className="font-normal text-slate-400">—</span> : formatearUSD(o.pago_repartidor_usd)}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

/**
 * Liquidación de repartidores.
 *
 * Es el tercer cuadro que hoy se arma a mano al final del día: cuántas carreras
 * hizo cada quien y cuánto se le debe. Aquí sale solo, y por rango de fechas
 * para poder pagar la semana completa de una vez.
 */
export function Liquidacion() {
  const { hoy } = useSesion()
  const [desde, setDesde] = useState(hoy)
  const [hasta, setHasta] = useState(hoy)
  const { ordenes, cargando, error } = useOrdenesRango(desde, hasta)

  const porDia = useMemo(() => liquidacionDesdeOrdenes(ordenes), [ordenes])
  const consolidado = useMemo(() => consolidarLiquidacion(porDia), [porDia])
  // Los retiros en el local no llevan repartidor por definición: contarlos aquí
  // haría creer que falta asignarlos.
  const sinAsignar = useMemo(
    () => ordenes.filter((o) => !o.repartidor_id && o.tipo !== 'pickup'),
    [ordenes],
  )

  const totalPagar = consolidado.reduce((s, f) => s + f.total_pagar_usd, 0)
  const totalCobrado = consolidado.reduce((s, f) => s + f.total_cobrado_usd, 0)
  const totalCarreras = consolidado.reduce((s, f) => s + f.carreras, 0)

  // Con el esquema actual el repartidor cobra el delivery completo, así que
  // «cobrado» y «a pagar» son la misma cifra. Se muestran solo si difieren.
  const conMargen = useMemo(() => hayMargenDeDelivery(consolidado), [consolidado])

  // Con qué moneda se liquida cada carrera: dólares en efectivo o dólares en
  // bolívares (las mixtas se asignan a la moneda de mayor monto; empate -> Bs).
  const entregas = useMemo(
    () => ordenes.filter((o) => o.tipo !== 'pickup' && o.repartidor_id && o.estado !== 'anulada'),
    [ordenes],
  )
  const desglosePorRepartidor = useMemo(() => {
    const mapa = new Map<string, DesglosePagoRepartidor>()
    for (const fila of consolidado) {
      const suyas = entregas.filter((o) => o.repartidor_id === fila.repartidor_id)
      mapa.set(fila.repartidor_id, desglosePagoRepartidor(suyas))
    }
    return mapa
  }, [consolidado, entregas])
  const totalDesglose = useMemo(() => desglosePagoRepartidor(entregas), [entregas])

  // Qué repartidores tienen el detalle abierto. Se admiten varios a la vez:
  // al pagar se comparan dos, y cerrar uno para abrir otro sería pelear con la
  // pantalla.
  const [abiertos, setAbiertos] = useState<Set<string>>(new Set())

  function alternar(id: string) {
    setAbiertos((previos) => {
      const siguiente = new Set(previos)
      if (siguiente.has(id)) siguiente.delete(id)
      else siguiente.add(id)
      return siguiente
    })
  }

  /** Las carreras de cada repartidor, en el orden en que las hizo. */
  const carrerasPorRepartidor = useMemo(() => {
    const mapa = new Map<string, OrdenDetalle[]>()
    for (const orden of entregas) {
      const suyas = mapa.get(orden.repartidor_id!) ?? []
      suyas.push(orden)
      mapa.set(orden.repartidor_id!, suyas)
    }
    for (const suyas of mapa.values()) {
      suyas.sort(
        (a, b) =>
          a.fecha_operativa.localeCompare(b.fecha_operativa) ||
          a.numero_factura.localeCompare(b.numero_factura, 'es', { numeric: true }),
      )
    }
    return mapa
  }, [entregas])

  const unSoloDia = desde === hasta

  // Cuántas columnas tiene la tabla, para que la fila del detalle las abarque
  // todas sin importar cuáles estén visibles.
  const columnas = 5 + (conMargen ? 2 : 0)

  return (
    <div className="space-y-4">
      {error && <Alerta tono="error">{error}</Alerta>}

      <Tarjeta
        titulo="Liquidación de repartidores"
        acciones={
          <>
            <label className="flex items-center gap-1.5 text-sm font-semibold text-slate-600">
              Desde
              <Entrada type="date" value={desde} onChange={(e) => setDesde(e.target.value)} className="min-h-10 w-auto text-sm" />
            </label>
            <label className="flex items-center gap-1.5 text-sm font-semibold text-slate-600">
              Hasta
              <Entrada type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} className="min-h-10 w-auto text-sm" />
            </label>
            <Boton
              variante="secundario"
              className="min-h-10 text-sm"
              disabled={ordenes.length === 0}
              onClick={() => void exportarLiquidacion(desde, hasta, ordenes)}
            >
              Bajar Excel
            </Boton>
            <Boton variante="secundario" className="min-h-10 text-sm" onClick={() => window.print()}>
              Imprimir
            </Boton>
          </>
        }
      >
        {cargando ? (
          <Cargando texto="Calculando carreras…" />
        ) : consolidado.length === 0 ? (
          <Vacio>No hay carreras asignadas en este rango.</Vacio>
        ) : (
          <>
            {/* El total a pagar siempre va en dólares —así está tarifada cada
                zona—, dividido en lo que se paga en dólares en efectivo y lo
                que se paga en dólares en bolívares. */}
            <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Dato etiqueta="Carreras" valor={totalCarreras} />
              <Dato etiqueta="Total a pagar" valor={formatearUSD(totalPagar)} tono="malo" />
              <Dato
                etiqueta="A pagar en $ (efectivo)"
                valor={formatearUSD(totalDesglose.pagar_efectivo_usd)}
                detalle={`${totalDesglose.carreras_efectivo} carrera${totalDesglose.carreras_efectivo === 1 ? '' : 's'}`}
              />
              <Dato
                etiqueta="A pagar en $ (en Bs)"
                valor={formatearUSD(totalDesglose.pagar_bs_usd)}
                detalle={`${totalDesglose.carreras_bs} carrera${totalDesglose.carreras_bs === 1 ? '' : 's'}`}
              />
              {conMargen && (
                <Dato
                  etiqueta="Margen del delivery"
                  valor={formatearUSD(totalCobrado - totalPagar)}
                  tono="bueno"
                  detalle={`Cobrado ${formatearUSD(totalCobrado)}`}
                />
              )}
            </div>

            <ContenedorTabla>
              <table className="w-full min-w-[44rem] text-sm">
                <thead>
                  <tr className="border-b-2 border-slate-300 text-left text-xs uppercase tracking-wide text-slate-500">
                    <th className="py-2 pr-3">Repartidor</th>
                    <th className="py-2 pr-3 text-right">Carreras</th>
                    <th className="py-2 pr-3 text-right">A pagar en $ (efectivo)</th>
                    <th className="py-2 pr-3 text-right">A pagar en $ (en Bs)</th>
                    <th className="py-2 pr-3 text-right">Total a pagar</th>
                    {conMargen && (
                      <>
                        <th className="py-2 pr-3 text-right">Cobrado al cliente</th>
                        <th className="py-2 text-right">Margen</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {consolidado.map((fila) => {
                    const suyo = desglosePorRepartidor.get(fila.repartidor_id)
                    const abierto = abiertos.has(fila.repartidor_id)
                    return (
                    <Fragment key={fila.repartidor_id}>
                    <tr className={`border-b border-slate-100 ${abierto ? 'bg-slate-50' : ''}`}>
                      <td className="py-2.5 pr-3">
                        {/* El nombre abre sus carreras: es la pregunta que sigue
                            apenas se mira cuánto se le debe. */}
                        <button
                          type="button"
                          onClick={() => alternar(fila.repartidor_id)}
                          aria-expanded={abierto}
                          className="flex min-h-9 items-center gap-2 text-left font-semibold text-slate-800 hover:text-marca-700"
                        >
                          <span
                            aria-hidden
                            className={`text-xs text-slate-400 transition-transform ${abierto ? 'rotate-90' : ''}`}
                          >
                            ▶
                          </span>
                          <span className="underline decoration-dotted underline-offset-4">{fila.repartidor}</span>
                        </button>
                      </td>
                      <td className="py-2.5 pr-3 text-right tabular-nums">{fila.carreras}</td>
                      <CeldaMoneda carreras={suyo?.carreras_efectivo ?? 0} pagar={suyo?.pagar_efectivo_usd ?? 0} />
                      <CeldaMoneda carreras={suyo?.carreras_bs ?? 0} pagar={suyo?.pagar_bs_usd ?? 0} />
                      <td className="py-2.5 pr-3 text-right text-lg font-bold tabular-nums text-slate-900">
                        {formatearUSD(fila.total_pagar_usd)}
                      </td>
                      {conMargen && (
                        <>
                          <td className="py-2.5 pr-3 text-right tabular-nums text-slate-500">
                            {formatearUSD(fila.total_cobrado_usd)}
                          </td>
                          <td className="py-2.5 text-right tabular-nums text-slate-500">
                            {formatearUSD(fila.margen_usd)}
                          </td>
                        </>
                      )}
                    </tr>
                    {abierto && (
                      <tr className="border-b border-slate-200 bg-slate-50">
                        <td colSpan={columnas} className="px-3 pb-4 pt-1">
                          <DetalleCarreras
                            carreras={carrerasPorRepartidor.get(fila.repartidor_id) ?? []}
                            mostrarFecha={!unSoloDia}
                          />
                        </td>
                      </tr>
                    )}
                    </Fragment>
                    )
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-300 font-bold">
                    <td className="py-2.5 pr-3">Total</td>
                    <td className="py-2.5 pr-3 text-right tabular-nums">{totalCarreras}</td>
                    <CeldaMoneda carreras={totalDesglose.carreras_efectivo} pagar={totalDesglose.pagar_efectivo_usd} />
                    <CeldaMoneda carreras={totalDesglose.carreras_bs} pagar={totalDesglose.pagar_bs_usd} />
                    <td className="py-2.5 pr-3 text-right text-lg tabular-nums">{formatearUSD(totalPagar)}</td>
                    {conMargen && (
                      <>
                        <td className="py-2.5 pr-3 text-right tabular-nums">{formatearUSD(totalCobrado)}</td>
                        <td className="py-2.5 text-right tabular-nums">{formatearUSD(totalCobrado - totalPagar)}</td>
                      </>
                    )}
                  </tr>
                </tfoot>
              </table>
            </ContenedorTabla>
          </>
        )}
      </Tarjeta>

      {sinAsignar.length > 0 && (
        <Alerta tono="aviso" titulo={`${sinAsignar.length} carrera(s) sin repartidor`}>
          Estas órdenes no se le están pagando a nadie: facturas{' '}
          {sinAsignar.map((o) => o.numero_factura).join(', ')}. Asígnalas desde Órdenes del día.
        </Alerta>
      )}

      {/* Con varios días, el desglose diario es lo que el repartidor va a
          querer ver si reclama que le falta una carrera. */}
      {!unSoloDia && porDia.length > 0 && (
        <Tarjeta titulo="Desglose por día">
          <ContenedorTabla>
            <table className="w-full min-w-[30rem] text-sm">
              <thead>
                <tr className="border-b border-slate-300 text-left text-xs uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-3">Fecha</th>
                  <th className="py-2 pr-3">Repartidor</th>
                  <th className="py-2 pr-3 text-right">Carreras</th>
                  <th className="py-2 text-right">A pagar</th>
                </tr>
              </thead>
              <tbody>
                {porDia.map((fila) => (
                  <tr key={`${fila.fecha_operativa}-${fila.repartidor_id}`} className="border-b border-slate-100">
                    <td className="py-2 pr-3">{formatearFecha(fila.fecha_operativa)}</td>
                    <td className="py-2 pr-3">{fila.repartidor}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{fila.carreras}</td>
                    <td className="py-2 text-right font-semibold tabular-nums">{formatearUSD(fila.total_pagar_usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ContenedorTabla>
        </Tarjeta>
      )}
    </div>
  )
}

export default Liquidacion
