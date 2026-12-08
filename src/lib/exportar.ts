import writeXlsxFile, { type Cell, type Row } from 'write-excel-file/browser'
import {
  ETIQUETA_ESTADO,
  ETIQUETA_METODO,
  ETIQUETA_TIPO,
  type LiquidacionRepartidor,
  type MetodoPago,
  type Moneda,
  type MonedaCobro,
  type OrdenDetalle,
  type TotalesCierre,
} from './tipos'
import {
  desgloseFacturada,
  detectarSaltosDeFactura,
  etiquetaDeCobro,
  formatearBS,
  formatearFecha,
  formatearUSD,
  monedaDeCobro,
  monedaDePagoRepartidor,
  TOLERANCIA_DESCUADRE_USD,
} from './reglas'
import { ETIQUETA_MONEDA_COBRO, ETIQUETA_MONEDA_FACTURADA, type MonedaFacturada } from './tipos'

/**
 * Un pago del día con los nombres ya resueltos.
 *
 * Las tablas guardan `cuenta_id` y `banco_id`; el reporte necesita los nombres,
 * y los catálogos viven en la sesión, así que la traducción se hace en la
 * pantalla y aquí llega lista para escribir.
 */
export interface PagoDelCierre {
  orden_id: string
  metodo: MetodoPago
  referencia: string | null
  emisor: string | null
  monto: number
  moneda: Moneda
  /** Cuenta nuestra donde cayó la plata: la columna «BANCO» del papel. */
  cuenta: string | null
  /** Banco desde el que el cliente lo mandó. */
  banco: string | null
}

/**
 * Cuenta las carreras por la moneda con la que se cobraron.
 *
 * Al repartidor se le paga con la plata que entró, así que hace falta saber
 * cuántas de sus carreras trajeron dólares y cuántas bolívares.
 */
export function carrerasPorMoneda(ordenes: OrdenDetalle[]): Record<MonedaCobro, number> {
  const conteo = { USD: 0, BS: 0, MIXTO: 0, SIN_PAGO: 0, FACTURADA: 0 }
  for (const orden of ordenes) conteo[monedaDeCobro(orden)] += 1
  return conteo
}

/**
 * Suma cuánto hay que pagarle al repartidor por cada moneda de cobro.
 *
 * El pago al repartidor está tarifado en dólares, cobre lo que cobre el cliente,
 * así que las cuatro cifras salen en dólares: la pregunta que responde no es
 * «cuánto vale en Bs» sino «de este total, qué parte corresponde a carreras que
 * entraron en bolívares», que es lo que decide con qué plata se le paga.
 */
export function pagoPorMoneda(ordenes: OrdenDetalle[]): Record<MonedaCobro, number> {
  const total = { USD: 0, BS: 0, MIXTO: 0, SIN_PAGO: 0, FACTURADA: 0 }
  for (const orden of ordenes) total[monedaDeCobro(orden)] += Number(orden.pago_repartidor_usd)
  return total
}

/**
 * Desglose final para liquidar a un repartidor en dos columnas concretas:
 * dólares en efectivo y dólares a pagar en bolívares.
 *
 * Todas las carreras (incluidas mixtas y facturadas aparte) se asignan a una
 * de las dos columnas según `monedaDePagoRepartidor`, de modo que ambos montos
 * siempre suman el total exacto a pagar.
 */
export interface DesglosePagoRepartidor {
  carreras_efectivo: number
  carreras_bs: number
  pagar_efectivo_usd: number
  pagar_bs_usd: number
  total_carreras: number
  total_pagar_usd: number
}

export function desglosePagoRepartidor(ordenes: OrdenDetalle[]): DesglosePagoRepartidor {
  let carreras_efectivo = 0
  let carreras_bs = 0
  let pagar_efectivo_usd = 0
  let pagar_bs_usd = 0

  for (const orden of ordenes) {
    const pago = Number(orden.pago_repartidor_usd)
    if (monedaDePagoRepartidor(orden) === 'USD') {
      carreras_efectivo += 1
      pagar_efectivo_usd += pago
    } else {
      carreras_bs += 1
      pagar_bs_usd += pago
    }
  }

  return {
    carreras_efectivo,
    carreras_bs,
    pagar_efectivo_usd,
    pagar_bs_usd,
    total_carreras: carreras_efectivo + carreras_bs,
    total_pagar_usd: pagar_efectivo_usd + pagar_bs_usd,
  }
}

/** Resume el conteo en una línea legible, omitiendo lo que no ocurrió. */
export function resumenMonedas(ordenes: OrdenDetalle[]): string {
  const conteo = carrerasPorMoneda(ordenes)
  const partes = (Object.keys(conteo) as Array<keyof typeof conteo>)
    .filter((clave) => conteo[clave] > 0)
    .map((clave) => `${conteo[clave]} en ${ETIQUETA_MONEDA_COBRO[clave].toLowerCase()}`)
  return partes.join(' · ')
}

/**
 * Exportación a Excel.
 *
 * Son dos reportes distintos porque responden preguntas distintas: el cierre
 * dice cómo cerró el día, y la liquidación dice a quién hay que pagarle cuánto.
 * Salen de los mismos datos que muestra la app, así que no pueden diferir de la
 * pantalla.
 */

const DINERO = '#,##0.00'
const ROJO = '#B91C1C'
const GRIS_CLARO = '#F1F5F9'
const GRIS_BORDE = '#CBD5E1'

// --- Piezas para armar las hojas -------------------------------------------

function titulo(texto: string, ancho: number): Row {
  return [
    { value: texto, fontSize: 16, fontWeight: 'bold', textColor: ROJO, columnSpan: ancho },
    ...vacias(ancho - 1),
  ]
}

function subtitulo(texto: string, ancho: number): Row {
  return [{ value: texto, fontSize: 11, textColor: '#475569', columnSpan: ancho }, ...vacias(ancho - 1)]
}

function seccion(texto: string, ancho: number): Row {
  return [
    {
      value: texto,
      fontWeight: 'bold',
      backgroundColor: GRIS_CLARO,
      bottomBorderStyle: 'thin',
      bottomBorderColor: GRIS_BORDE,
      columnSpan: ancho,
    },
    ...vacias(ancho - 1),
  ]
}

function encabezados(textos: string[]): Row {
  return textos.map((texto) => ({
    value: texto,
    fontWeight: 'bold',
    backgroundColor: GRIS_CLARO,
    bottomBorderStyle: 'thin',
    bottomBorderColor: GRIS_BORDE,
    align: texto.includes('$') || texto === 'Cantidad' || texto === 'Monto' || texto === 'Mixtas' || texto.startsWith('Carreras')
      ? 'right'
      : 'left',
  })) as Row
}

/** La primera letra en mayúscula: el desglose se arma en minúsculas. */
function capitalizar(texto: string): string {
  return texto.charAt(0).toUpperCase() + texto.slice(1)
}

function vacias(cuantas: number): Row {
  return Array.from({ length: Math.max(cuantas, 0) }, () => null)
}

const FILA_VACIA: Row = []

function dinero(valor: number, negrita = false): Cell {
  return { value: Number(valor), type: Number, format: DINERO, align: 'right', fontWeight: negrita ? 'bold' : undefined }
}

function texto(valor: string | null, negrita = false): Cell {
  return { value: valor ?? '', type: String, fontWeight: negrita ? 'bold' : undefined }
}

function entero(valor: number, negrita = false): Cell {
  return { value: Number(valor), type: Number, align: 'right', fontWeight: negrita ? 'bold' : undefined }
}

/** Renglón de resumen: concepto a la izquierda, monto en dólares y en bolívares. */
function renglonResumen(concepto: string, usd: number, tasa: number, negrita = false): Row {
  return [texto(concepto, negrita), dinero(usd, negrita), dinero(usd * tasa, negrita)]
}

// --- Cierre de jornada ------------------------------------------------------

// Cinco columnas: las secciones de arriba usan cuatro, y la de facturadas
// aparte necesita una más para el repartidor y la moneda.
const ANCHOS_CIERRE = [{ width: 30 }, { width: 20 }, { width: 18 }, { width: 16 }, { width: 16 }]

/**
 * Reporte de cierre: cómo cerró el día.
 *
 * Primero los totales, después el desglose por forma de pago y por zona, y al
 * final lo que quedó pendiente de revisar. El detalle de las órdenes va en su
 * propia hoja para que la primera se pueda imprimir en una página.
 */
export async function exportarCierre(
  fecha: string,
  ordenes: OrdenDetalle[],
  totales: TotalesCierre,
  tasa: number,
  pagos: PagoDelCierre[] = [],
) {
  // Las facturadas aparte se cobraron por la caja del local: se sacan de todos
  // los desgloses de caja y se reportan solas al final.
  const facturadas = ordenes.filter((o) => o.facturada_aparte)
  const deLaCaja = ordenes.filter((o) => !o.facturada_aparte)

  const conMargen = Math.abs(totales.margen_delivery_usd) >= 0.01
  const filas: Row[] = [
    titulo('Broaster Express La Candelaria', 4),
    subtitulo(`Cierre de jornada — ${formatearFecha(fecha)}`, 4),
    subtitulo(`Tasa del día: ${tasa} Bs/$`, 4),
    FILA_VACIA,

    seccion('Resumen de la caja del delivery', 4),
    [texto('Concepto', true), texto('Dólares', true), texto('Bolívares', true)],
    [texto('Órdenes'), entero(totales.ordenes)],
    renglonResumen('Ventas (sin delivery)', totales.ventas_usd, tasa),
    renglonResumen('Delivery cobrado', totales.delivery_cobrado_usd, tasa),
    renglonResumen('Total facturado', totales.total_usd, tasa, true),
    FILA_VACIA,
    renglonResumen('A pagar a repartidores', totales.delivery_pagado_usd, tasa),
  ]

  // El margen solo aparece si existe: hoy el repartidor cobra el delivery
  // completo, así que una fila en cero sería ruido.
  if (conMargen) filas.push(renglonResumen('Margen del delivery', totales.margen_delivery_usd, tasa))

  filas.push(FILA_VACIA, seccion('Por forma de pago', 4), encabezados(['Forma de pago', 'Cantidad', 'Bolívares', 'Dólares']))

  for (const [metodo, fila] of Object.entries(totales.por_metodo)) {
    filas.push([
      texto(ETIQUETA_METODO[metodo as MetodoPago] ?? metodo),
      entero(fila.cantidad),
      fila.monto_bs > 0 ? dinero(fila.monto_bs) : texto('—'),
      dinero(fila.monto_usd),
    ])
  }

  const totalMetodosUsd = Object.values(totales.por_metodo).reduce((s, f) => s + f.monto_usd, 0)
  filas.push([texto('Total cobrado', true), null, null, dinero(totalMetodosUsd, true)])

  // Por zona: dice de dónde viene el delivery y ayuda a revisar las tarifas.
  const porZona = new Map<string, { entregas: number; cobrado: number }>()
  for (const orden of deLaCaja.filter((o) => o.tipo !== 'pickup')) {
    const acumulado = porZona.get(orden.zona) ?? { entregas: 0, cobrado: 0 }
    acumulado.entregas += 1
    acumulado.cobrado += Number(orden.tarifa_cliente_usd)
    porZona.set(orden.zona, acumulado)
  }

  // Los pick up se cuentan aparte: entran en la caja, pero no son
  // una entrega y meterlos entre las zonas falsearía el reporte del delivery.
  const pickups = deLaCaja.filter((o) => o.tipo === 'pickup')
  if (pickups.length) {
    filas.push(
      FILA_VACIA,
      seccion('Pick Up', 4),
      [
        texto(`${pickups.length} pedido${pickups.length === 1 ? '' : 's'} que el cliente vino a buscar`),
        dinero(pickups.reduce((suma, o) => suma + Number(o.total_usd), 0), true),
      ],
    )
  }

  const entregas = deLaCaja.filter((o) => o.tipo !== 'pickup')
  if (entregas.length) {
    const conteo = carrerasPorMoneda(entregas)
    filas.push(
      FILA_VACIA,
      seccion('Carreras según la moneda con que se cobraron', 5),
      encabezados(['Cobrado en', 'Carreras', 'Entró en Bs', 'Entró en $', 'Delivery $']),
      ...(['USD', 'BS', 'MIXTO', 'SIN_PAGO'] as const)
        .filter((clave) => conteo[clave] > 0)
        .map((clave) => {
          const suyas = entregas.filter((o) => monedaDeCobro(o) === clave)
          const bolivares = suyas.reduce((suma, o) => suma + Number(o.pagado_bs), 0)
          const divisa = suyas.reduce((suma, o) => suma + Number(o.pagado_divisa_usd), 0)
          return [
            texto(ETIQUETA_MONEDA_COBRO[clave]),
            entero(suyas.length),
            // Lo que entró tal cual, sin convertir: en una mixta es lo único que
            // dice cuánto salió de cada caja.
            bolivares > 0 ? dinero(bolivares) : texto('—'),
            divisa > 0 ? dinero(divisa) : texto('—'),
            dinero(suyas.reduce((suma, o) => suma + Number(o.tarifa_cliente_usd), 0)),
          ]
        }),
    )
  }

  filas.push(FILA_VACIA, seccion('Por zona (solo delivery)', 4), encabezados(['Zona', 'Entregas', 'Delivery cobrado $']))
  for (const [zona, datos] of [...porZona.entries()].sort((a, b) => b[1].entregas - a[1].entregas)) {
    filas.push([texto(zona), entero(datos.entregas), dinero(datos.cobrado)])
  }

  // Las comandas que se facturaron por la caja del local. Van al final y
  // completamente aparte: ninguna de sus cifras entró en las de arriba. La
  // única columna que importa es la carrera, que sí hay que desembolsar.
  if (facturadas.length) {
    filas.push(
      FILA_VACIA,
      seccion('Facturadas aparte por caja — NO suman en la caja del delivery', 5),
      [
        {
          value:
            'Estas comandas salieron con factura fiscal por la caja del local. Sus montos no están incluidos en ningún total de este cierre. Lo único que hay que pagar es la carrera de cada una, con la plata de la moneda en que cobraron.',
          type: String,
          columnSpan: 5,
          textColor: '#92400E',
        },
      ],
      encabezados(['Factura fiscal', 'Cliente', 'Repartidor', 'Pagó en', 'Carrera a pagar $']),
    )

    for (const orden of [...facturadas].sort((a, b) =>
      a.numero_factura.localeCompare(b.numero_factura, 'es', { numeric: true }),
    )) {
      filas.push([
        texto(orden.numero_factura),
        texto(orden.cliente_nombre),
        orden.repartidor ? texto(orden.repartidor) : { value: 'SIN ASIGNAR', type: String, textColor: ROJO },
        // Con qué moneda cobró la otra caja: es lo que decide de dónde sale la
        // plata para pagarle la carrera al repartidor.
        orden.moneda_facturada
          ? texto(capitalizar(desgloseFacturada(orden)))
          : { value: 'SIN ESPECIFICAR', type: String, textColor: ROJO },
        dinero(orden.pago_repartidor_usd),
      ])
    }

    const cobradoPorElLocal = facturadas.reduce((suma, o) => suma + Number(o.total_usd), 0)
    const pedidoPorElLocal = facturadas.reduce((suma, o) => suma + Number(o.monto_pedido_usd), 0)

    filas.push([
      texto('Solo esto se paga', true),
      texto(`${facturadas.length} comanda${facturadas.length === 1 ? '' : 's'}`),
      null,
      null,
      dinero(
        facturadas.reduce((suma, o) => suma + Number(o.pago_repartidor_usd), 0),
        true,
      ),
    ])

    // Lo que cobró la otra caja. No suma acá, pero es exactamente la cifra que
    // falta cuando se compara este cierre contra el del local y no cuadran, así
    // que dejarla fuera del reporte obliga a sacarla a mano.
    filas.push([
      {
        value: `La caja del local cobró ${cobradoPorElLocal.toFixed(2)} $ por estas comandas (${pedidoPorElLocal.toFixed(2)} de pedido + ${(cobradoPorElLocal - pedidoPorElLocal).toFixed(2)} de delivery). Esa plata no está en esta caja: si este cierre no cuadra contra el del local, esa es la diferencia.`,
        type: String,
        columnSpan: 5,
        textColor: '#92400E',
      },
    ])

    // Y partido por moneda, que es como hay que sacar la plata para pagarlas.
    for (const moneda of ['BS', 'USD', 'MIXTO'] as MonedaFacturada[]) {
      const suyas = facturadas.filter((o) => o.moneda_facturada === moneda)
      if (suyas.length === 0) continue
      filas.push([
        texto(`  Cobradas en ${ETIQUETA_MONEDA_FACTURADA[moneda].toLowerCase()}`),
        entero(suyas.length),
        // En la mixta, lo que la otra caja recibió de cada moneda: es lo que
        // dice de dónde sacar la plata de estas carreras.
        moneda === 'MIXTO'
          ? texto(formatearBS(suyas.reduce((s, o) => s + (Number(o.facturada_bs) || 0), 0)))
          : null,
        moneda === 'MIXTO'
          ? texto(formatearUSD(suyas.reduce((s, o) => s + (Number(o.facturada_divisa_usd) || 0), 0)))
          : null,
        dinero(suyas.reduce((suma, o) => suma + Number(o.pago_repartidor_usd), 0)),
      ])
    }
    const sinMoneda = facturadas.filter((o) => !o.moneda_facturada)
    if (sinMoneda.length) {
      filas.push([
        { value: '  Sin especificar con qué pagaron', type: String, textColor: ROJO },
        entero(sinMoneda.length),
        null,
        null,
        dinero(sinMoneda.reduce((suma, o) => suma + Number(o.pago_repartidor_usd), 0)),
      ])
    }
  }

  // Lo que quedó por revisar. Va al final, pero es lo que hay que mirar primero
  // cuando algo no cuadra.
  const saltos = detectarSaltosDeFactura(ordenes.map((o) => o.numero_factura))
  // La facturada aparte no tiene pagos cargados acá porque no le corresponden:
  // medirle el descuadre la marcaría en rojo todos los días sin motivo.
  const descuadradas = deLaCaja.filter((o) => Math.abs(o.diferencia_usd) > TOLERANCIA_DESCUADRE_USD)
  // Sin repartidor sí entra: esa también la lleva alguien.
  const sinRepartidor = ordenes.filter((o) => !o.repartidor_id && o.tipo !== 'pickup')

  if (saltos.length || descuadradas.length || sinRepartidor.length) {
    filas.push(FILA_VACIA, seccion('Revisar', 4))
    if (saltos.length) {
      filas.push([{ value: `Faltan facturas en el correlativo: ${saltos.join(', ')}`, textColor: ROJO, columnSpan: 4 }])
    }
    for (const orden of descuadradas) {
      filas.push([
        { value: `Factura ${orden.numero_factura}`, textColor: ROJO },
        {
          value: `${orden.diferencia_usd < 0 ? 'Faltan' : 'Sobran'} ${Math.abs(orden.diferencia_usd).toFixed(2)} $`,
          textColor: ROJO,
          columnSpan: 3,
        },
      ])
    }
    for (const orden of sinRepartidor) {
      filas.push([
        { value: `Factura ${orden.numero_factura}`, textColor: ROJO },
        { value: 'Sin repartidor asignado', textColor: ROJO, columnSpan: 3 },
      ])
    }
  }

  await writeXlsxFile(
    [
      { data: filas, sheet: 'Cierre', columns: ANCHOS_CIERRE },
      {
        data: hojaDetalle(ordenes),
        sheet: 'Detalle',
        columns: ANCHOS_DETALLE,
        stickyRowsCount: 1,
      },
      { data: hojaPagos(ordenes, pagos, tasa), sheet: 'Pagos', columns: ANCHOS_PAGOS, stickyRowsCount: 1 },
    ],
    { fontFamily: 'Calibri', fontSize: 11 },
  ).toFile(`cierre-${fecha}.xlsx`)
}

// --- Detalle de órdenes (hoja compartida) -----------------------------------

const ANCHOS_DETALLE = [
  { width: 5 },
  { width: 11 },
  { width: 16 },
  { width: 24 },
  { width: 16 },
  { width: 34 },
  { width: 18 },
  { width: 18 },
  { width: 11 },
  { width: 11 },
  { width: 11 },
  { width: 11 },
  { width: 12 },
  { width: 12 },
  { width: 26 },
]

function hojaDetalle(ordenes: OrdenDetalle[]): Row[] {
  const filas: Row[] = [
    encabezados([
      'N°',
      'Factura',
      'Tipo',
      'Cliente',
      'Teléfono',
      'Dirección',
      'Zona',
      'Repartidor',
      'Pedido $',
      'Delivery $',
      'Total $',
      'Pagado $',
      'Diferencia $',
      'Estado',
      'Referencia(s)',
    ]),
  ]

  ordenes.forEach((orden, i) => {
    const descuadrada = Math.abs(orden.diferencia_usd) > TOLERANCIA_DESCUADRE_USD
    filas.push([
      // El número de comanda del día, como la columna «N.» del papel.
      entero(i + 1),
      texto(orden.numero_factura),
      // Se marca en la columna del tipo para que quien filtre esta hoja sepa que
      // esa fila no está sumada en los totales de la primera.
      orden.facturada_aparte
        ? { value: 'Delivery facturado aparte', type: String, textColor: '#92400E' }
        : texto(ETIQUETA_TIPO[orden.tipo]),
      texto(orden.cliente_nombre),
      texto(orden.cliente_telefono),
      texto(orden.direccion),
      texto(orden.zona),
      // "SIN ASIGNAR" en vez de una celda vacía: la fila que no se le paga a
      // nadie tiene que saltar a la vista.
      orden.repartidor
        ? texto(orden.repartidor)
        : orden.tipo === 'pickup'
          ? texto('—')
          : { value: 'SIN ASIGNAR', type: String, textColor: ROJO },
      dinero(orden.monto_pedido_usd),
      dinero(orden.tarifa_cliente_usd),
      dinero(orden.total_usd),
      dinero(orden.pagado_usd),
      {
        value: Number(orden.diferencia_usd),
        type: Number,
        format: DINERO,
        align: 'right',
        textColor: descuadrada ? ROJO : undefined,
      },
      texto(ETIQUETA_ESTADO[orden.estado]),
      // Como texto a propósito: una referencia de doce dígitos guardada como
      // número perdería los ceros de adelante y Excel la mostraría en notación
      // científica, que es justo el dato que hay que poder buscar y cotejar.
      texto(orden.referencias ?? ''),
    ])
  })

  return filas
}

// --- Pagos recibidos --------------------------------------------------------

const ANCHOS_PAGOS = [
  { width: 11 },
  { width: 24 },
  { width: 18 },
  { width: 20 },
  { width: 20 },
  { width: 20 },
  { width: 16 },
  { width: 14 },
  { width: 9 },
  { width: 14 },
]

/**
 * Un renglón por pago, con su referencia.
 *
 * Es la hoja que reemplaza al papel: la administradora entra al banco, busca la
 * referencia y la tacha. Va aparte del detalle porque una orden puede tener dos
 * pagos —parte pago móvil, parte efectivo— y meterlos en la misma fila obligaría
 * a elegir cuál referencia mostrar.
 */
function hojaPagos(ordenes: OrdenDetalle[], pagos: PagoDelCierre[], tasa: number): Row[] {
  const porId = new Map(ordenes.map((orden) => [orden.id, orden]))

  const filas: Row[] = [
    encabezados([
      'Factura',
      'Cliente',
      'Forma de pago',
      'Cuenta que recibió',
      'Banco del cliente',
      'Referencia',
      'Teléfono o cédula',
      'Monto',
      'Moneda',
      'Equivalente $',
    ]),
  ]

  const ordenados = [...pagos].sort((a, b) => {
    const facturaA = porId.get(a.orden_id)?.numero_factura ?? ''
    const facturaB = porId.get(b.orden_id)?.numero_factura ?? ''
    return facturaA.localeCompare(facturaB, 'es', { numeric: true })
  })

  let totalUsd = 0

  for (const pago of ordenados) {
    const orden = porId.get(pago.orden_id)
    const monto = Number(pago.monto)
    const tasaDelPago = Number(orden?.tasa_bs_por_usd) || tasa
    const enUsd = pago.moneda === 'USD' ? monto : tasaDelPago > 0 ? monto / tasaDelPago : 0
    totalUsd += enUsd

    filas.push([
      texto(orden?.numero_factura ?? ''),
      texto(orden?.cliente_nombre ?? ''),
      texto(ETIQUETA_METODO[pago.metodo] ?? pago.metodo),
      texto(pago.cuenta),
      texto(pago.banco),
      // Texto, no número: ver el comentario de la hoja de detalle.
      pago.referencia ? texto(pago.referencia) : { value: '—', type: String, textColor: '#94A3B8' },
      texto(pago.emisor),
      dinero(monto),
      texto(pago.moneda === 'USD' ? '$' : 'Bs'),
      dinero(enUsd),
    ])
  }

  if (ordenados.length === 0) {
    filas.push([{ value: 'No hay pagos cargados en esta jornada.', type: String, columnSpan: 10 }])
    return filas
  }

  filas.push([
    texto('Total', true),
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    {
      value: totalUsd,
      type: Number,
      format: DINERO,
      align: 'right',
      fontWeight: 'bold',
      topBorderStyle: 'thin',
      topBorderColor: GRIS_BORDE,
    },
  ])

  return filas
}

// --- Liquidación de repartidores --------------------------------------------

// Siete columnas: las dos últimas separan lo que se paga en dólares en efectivo
// de lo que se paga en dólares en bolívares.
const ANCHOS_LIQUIDACION = [
  { width: 14 },
  { width: 12 },
  { width: 22 },
  { width: 34 },
  { width: 20 },
  { width: 22 },
  { width: 22 },
]

const ANCHOS_TOTAL_POR_REPARTIDOR = [
  { width: 26 },
  { width: 11 },
  { width: 24 },
  { width: 24 },
  { width: 18 },
]

/**
 * Construye las filas de las dos pestañas del Excel de liquidación:
 *
 * 1. `liquidacion`: detalle carrera por carrera agrupado por repartidor, con
 *    el monto a pagar en dólares en efectivo por un lado y el monto a pagar en
 *    dólares en bolívares por el otro.
 * 2. `totalPorRepartidor`: tabla consolidada del rango seleccionado (`desde` a
 *    `hasta`) con una fila por repartidor y el total a pagar a cada uno.
 */
export function armarHojasLiquidacion(desde: string, hasta: string, ordenes: OrdenDetalle[]) {
  const conRepartidor = ordenes.filter((o) => o.repartidor_id && o.estado !== 'anulada' && o.tipo !== 'pickup')
  const porRepartidor = new Map<string, OrdenDetalle[]>()
  for (const orden of conRepartidor) {
    const nombre = orden.repartidor ?? 'Sin nombre'
    porRepartidor.set(nombre, [...(porRepartidor.get(nombre) ?? []), orden])
  }

  const repartidoresOrdenados = [...porRepartidor.keys()].sort((a, b) => a.localeCompare(b, 'es'))

  const rango =
    desde === hasta ? formatearFecha(desde) : `Del ${formatearFecha(desde)} al ${formatearFecha(hasta)}`

  const filas: Row[] = [
    titulo('Broaster Express La Candelaria', 7),
    subtitulo(`Liquidación de repartidores — ${rango}`, 7),
    subtitulo(
      'Montos en dólares. En carreras mixtas se asigna a la moneda con mayor monto (si son iguales, en bolívares).',
      7,
    ),
    FILA_VACIA,
  ]

  const totalGlobal = desglosePagoRepartidor(conRepartidor)

  for (const nombre of repartidoresOrdenados) {
    const suyas = porRepartidor.get(nombre)!
    const desglose = desglosePagoRepartidor(suyas)

    filas.push(
      [
        {
          value: nombre,
          fontWeight: 'bold',
          fontSize: 13,
          textColor: ROJO,
          bottomBorderStyle: 'thin',
          bottomBorderColor: ROJO,
          columnSpan: 7,
        },
        ...vacias(6),
      ],
      encabezados([
        'Fecha',
        'Factura',
        'Cliente',
        'Cobrado en',
        'Referencia',
        'A pagar en $ (efectivo)',
        'A pagar en $ (en Bs)',
      ]),
    )

    for (const orden of [...suyas].sort(
      (a, b) =>
        a.fecha_operativa.localeCompare(b.fecha_operativa) ||
        a.numero_factura.localeCompare(b.numero_factura, 'es', { numeric: true }),
    )) {
      const pagaEnEfectivo = monedaDePagoRepartidor(orden) === 'USD'
      filas.push([
        texto(formatearFecha(orden.fecha_operativa)),
        texto(orden.numero_factura),
        texto(orden.cliente_nombre),
        texto(etiquetaDeCobro(orden)),
        // Al lado de la factura, siempre: es con lo que se coteja cada carrera.
        texto(orden.referencias ?? ''),
        pagaEnEfectivo ? dinero(orden.pago_repartidor_usd) : null,
        pagaEnEfectivo ? null : dinero(orden.pago_repartidor_usd),
      ])
    }

    filas.push(
      [
        {
          value: `${suyas.length} carrera${suyas.length === 1 ? '' : 's'} — Total ${formatearUSD(desglose.total_pagar_usd)}`,
          fontWeight: 'bold',
          columnSpan: 5,
        },
        ...vacias(4),
        {
          value: desglose.pagar_efectivo_usd,
          type: Number,
          format: DINERO,
          align: 'right',
          fontWeight: 'bold',
          topBorderStyle: 'thin',
          topBorderColor: GRIS_BORDE,
        },
        {
          value: desglose.pagar_bs_usd,
          type: Number,
          format: DINERO,
          align: 'right',
          fontWeight: 'bold',
          topBorderStyle: 'thin',
          topBorderColor: GRIS_BORDE,
        },
      ],
      FILA_VACIA,
    )
  }

  filas.push(
    [
      { value: 'TOTAL A PAGAR', fontWeight: 'bold', fontSize: 12, columnSpan: 4 },
      ...vacias(3),
      { value: `${totalGlobal.total_carreras} carreras`, fontWeight: 'bold', align: 'right' },
      {
        value: totalGlobal.pagar_efectivo_usd,
        type: Number,
        format: DINERO,
        align: 'right',
        fontWeight: 'bold',
        fontSize: 12,
        topBorderStyle: 'double',
        topBorderColor: '#0F172A',
      },
      {
        value: totalGlobal.pagar_bs_usd,
        type: Number,
        format: DINERO,
        align: 'right',
        fontWeight: 'bold',
        fontSize: 12,
        topBorderStyle: 'double',
        topBorderColor: '#0F172A',
      },
    ],
    [
      { value: 'TOTAL GENERAL ($ efectivo + $ en Bs)', fontWeight: 'bold', fontSize: 12, columnSpan: 6 },
      ...vacias(5),
      {
        value: totalGlobal.total_pagar_usd,
        type: Number,
        format: DINERO,
        align: 'right',
        fontWeight: 'bold',
        fontSize: 12,
      },
    ],
  )

  // Las que no se le pagan a nadie se listan aparte, para que no se pierdan.
  const sinAsignar = ordenes.filter((o) => !o.repartidor_id && o.estado !== 'anulada' && o.tipo !== 'pickup')
  if (sinAsignar.length) {
    filas.push(
      FILA_VACIA,
      seccion('Carreras sin repartidor asignado', 7),
      encabezados(['Fecha', 'Factura', 'Cliente', 'Zona', 'Referencia', 'Delivery $', '']),
    )
    for (const orden of sinAsignar) {
      filas.push([
        texto(formatearFecha(orden.fecha_operativa)),
        { value: orden.numero_factura, type: String, textColor: ROJO },
        texto(orden.cliente_nombre),
        texto(orden.zona),
        texto(orden.referencias ?? ''),
        dinero(orden.tarifa_cliente_usd),
        null,
      ])
    }
  }

  // Segunda pestaña: total a pagar a cada repartidor en el rango seleccionado.
  const cabecerasTotal = [
    'Repartidor',
    'Carreras',
    'A pagar en $ (efectivo)',
    'A pagar en $ (en Bs)',
    'TOTAL a pagar $',
  ]

  const totalPorRepartidor: Row[] = [
    titulo('Total a pagar por repartidor', cabecerasTotal.length),
    subtitulo(`Período del extracto: ${rango}`, cabecerasTotal.length),
    subtitulo(
      'Montos en dólares. En carreras mixtas se asigna a la moneda con mayor monto (si son iguales, en bolívares).',
      cabecerasTotal.length,
    ),
    FILA_VACIA,
    encabezados(cabecerasTotal),
  ]

  for (const nombre of repartidoresOrdenados) {
    const suyas = porRepartidor.get(nombre)!
    const desglose = desglosePagoRepartidor(suyas)
    totalPorRepartidor.push([
      texto(nombre),
      entero(desglose.total_carreras),
      dinero(desglose.pagar_efectivo_usd),
      dinero(desglose.pagar_bs_usd),
      dinero(desglose.total_pagar_usd, true),
    ])
  }

  totalPorRepartidor.push([
    texto('TOTAL', true),
    entero(totalGlobal.total_carreras, true),
    {
      value: totalGlobal.pagar_efectivo_usd,
      type: Number,
      format: DINERO,
      align: 'right',
      fontWeight: 'bold',
      topBorderStyle: 'double',
      topBorderColor: '#0F172A',
    },
    {
      value: totalGlobal.pagar_bs_usd,
      type: Number,
      format: DINERO,
      align: 'right',
      fontWeight: 'bold',
      topBorderStyle: 'double',
      topBorderColor: '#0F172A',
    },
    {
      value: totalGlobal.total_pagar_usd,
      type: Number,
      format: DINERO,
      align: 'right',
      fontWeight: 'bold',
      topBorderStyle: 'double',
      topBorderColor: '#0F172A',
    },
  ])

  return { liquidacion: filas, totalPorRepartidor }
}

/**
 * Liquidación: a quién hay que pagarle cuánto.
 *
 * Va agrupada por repartidor, con sus carreras listadas debajo y el subtotal al
 * cierre de cada grupo, más una segunda pestaña con el total a pagar a cada
 * repartidor en el período seleccionado.
 */
export async function exportarLiquidacion(desde: string, hasta: string, ordenes: OrdenDetalle[]) {
  const { liquidacion, totalPorRepartidor } = armarHojasLiquidacion(desde, hasta, ordenes)

  await writeXlsxFile(
    [
      { data: liquidacion, sheet: 'Liquidación', columns: ANCHOS_LIQUIDACION },
      {
        data: totalPorRepartidor,
        sheet: 'Total por repartidor',
        columns: ANCHOS_TOTAL_POR_REPARTIDOR,
        stickyRowsCount: 5,
      },
    ],
    { fontFamily: 'Calibri', fontSize: 11 },
  ).toFile(`liquidacion-${desde}-a-${hasta}.xlsx`)
}

// --- Cálculos compartidos ---------------------------------------------------

/**
 * Si el local se queda con alguna parte del delivery.
 *
 * Hoy al repartidor se le paga el delivery completo, así que el margen es cero
 * en todas las zonas y mostrar esas columnas sería llenar el reporte de ceros.
 * Se calcula en vez de darlo por sentado para que el día que se decida dejar un
 * margen, las columnas reaparezcan solas sin tocar código.
 */
export function hayMargenDeDelivery(filas: LiquidacionRepartidor[]): boolean {
  return filas.some((fila) => Math.abs(Number(fila.margen_usd)) >= 0.01)
}

/**
 * Agrupa la liquidación por repartidor sumando todos los días del rango.
 *
 * La vista SQL devuelve una fila por repartidor y por día; para pagarle a
 * alguien la semana completa hace falta el consolidado.
 */
export function consolidarLiquidacion(filas: LiquidacionRepartidor[]): LiquidacionRepartidor[] {
  const porRepartidor = new Map<string, LiquidacionRepartidor>()

  for (const fila of filas) {
    const acumulado = porRepartidor.get(fila.repartidor_id)
    if (acumulado) {
      acumulado.carreras += Number(fila.carreras)
      acumulado.total_pagar_usd += Number(fila.total_pagar_usd)
      acumulado.total_cobrado_usd += Number(fila.total_cobrado_usd)
      acumulado.margen_usd += Number(fila.margen_usd)
    } else {
      porRepartidor.set(fila.repartidor_id, {
        ...fila,
        carreras: Number(fila.carreras),
        total_pagar_usd: Number(fila.total_pagar_usd),
        total_cobrado_usd: Number(fila.total_cobrado_usd),
        margen_usd: Number(fila.margen_usd),
      })
    }
  }

  return [...porRepartidor.values()].sort((a, b) => a.repartidor.localeCompare(b.repartidor, 'es'))
}

/**
 * Arma la liquidación a partir de las órdenes ya cargadas en el navegador.
 *
 * Es la misma cuenta que hace la vista `v_liquidacion_repartidores` en SQL, y
 * existe para no tener que ir al servidor otra vez cuando las órdenes del rango
 * ya están en pantalla. Las órdenes sin repartidor quedan fuera a propósito:
 * no se le pueden pagar a nadie.
 */
export function liquidacionDesdeOrdenes(ordenes: OrdenDetalle[]): LiquidacionRepartidor[] {
  const filas: LiquidacionRepartidor[] = []
  const indice = new Map<string, LiquidacionRepartidor>()

  for (const orden of ordenes) {
    if (!orden.repartidor_id || orden.estado === 'anulada' || orden.tipo === 'pickup') continue
    const clave = `${orden.fecha_operativa}|${orden.repartidor_id}`
    let fila = indice.get(clave)
    if (!fila) {
      fila = {
        fecha_operativa: orden.fecha_operativa,
        repartidor_id: orden.repartidor_id,
        repartidor: orden.repartidor ?? 'Sin nombre',
        carreras: 0,
        total_pagar_usd: 0,
        total_cobrado_usd: 0,
        margen_usd: 0,
      }
      indice.set(clave, fila)
      filas.push(fila)
    }
    fila.carreras += 1
    fila.total_pagar_usd += Number(orden.pago_repartidor_usd)
    fila.total_cobrado_usd += Number(orden.tarifa_cliente_usd)
    fila.margen_usd += Number(orden.margen_delivery_usd)
  }

  return filas
}
