# 26 · Costos en Indicadores y reportes descargables (dic. 2026)

Fuente: «NEXA: dashboard de gerencia, costos y reportes» (propuesta de Ignacio
del 19/12/2026, después de recorrer el sistema con Gerencia). Matías aprobó el
20/12 una **versión recortada** de costos y de reportes. Este documento guarda
qué se hizo, qué se dejó afuera y **por qué**, para explicárselo al cliente.

## Por qué se recortó

En el ejemplo de la propia propuesta, la materia prima es el 75 % del costo y
la mano de obra con los gastos de fábrica son casi todo el resto. Los demás
datos mueven poco el número final y obligan a cargar y mantener pantallas todos
los meses. La idea es tener rápido un costo por m² y un margen confiables, y
sumar detalle sólo si Gerencia lo necesita al usarlo.

## Costos: qué entra

| Dato | Cómo se carga | Quién |
|---|---|---|
| Precio de materia prima | Tres precios por kg: copolímero, plastomer y master (todos los colores de master comparten precio). El sistema sugiere el promedio de las compras cargadas, ponderado por kg. | Gerencia / Administración |
| Grupo de cada material | Cada material se asigna a uno de los tres grupos. Homopolímero, polietileno y los sobrantes van por defecto con el copolímero; la molienda no tiene costo. | Gerencia / Administración |
| Mano de obra | Un solo costo por hora de operario, con cargas. | Gerencia / Administración |
| Gastos del mes | Una tabla: concepto, importe, % que se lleva NEXA y si es de fábrica o de administración. La energía es un concepto más. | Gerencia / Administración |
| Horas de máquina por mes | Un número fijo (ej. 320 h) para repartir los gastos. | Gerencia / Administración |
| Precio de venta | Precio de lista sin IVA por producto, por pieza o por m². | Gerencia / Administración |

Los valores se cargan **por mes**. Un mes sin cargar usa el último mes cargado
(los valores siguen vigentes hasta que se cargue uno nuevo). Cada cambio queda
en el Historial de cambios.

## Cálculo

Por cada producción terminada, con los valores del mes en que terminó:

- Materia prima: kg consumidos de cada grupo × su precio por kg.
- Mano de obra: horas de máquina × costo por hora (un operario por máquina).
- Gastos de fábrica: horas de máquina × (gastos de fábrica del mes × % NEXA ÷
  horas de máquina por mes).
- Gastos de administración: igual, con los de administración.
- Costo por pieza: costo ÷ piezas que pasaron a stock. Costo por m²: costo por
  pieza ÷ m² por pieza (sólo pisos).
- Margen: precio de venta sin IVA − costo por pieza; en %, sobre el precio.

Se muestra también el subtotal **sin administración**. Si falta un dato (un
precio, el costo de la hora), el costo se marca **incompleto** y se dice qué
falta; nunca se muestra como $ 0.

## Qué se dejó afuera y por qué

| De la propuesta | Por qué no |
|---|---|
| Recupero de molienda | La molienda que vuelve a la máquina ya baja el consumo de material virgen: el ahorro aparece solo. Valorizarla aparte suma un dato discutible (¿a qué precio?) para un efecto chico. |
| Embalaje (caja, etiqueta, pallet) | Alrededor del 1,5 % del costo y otra pestaña para mantener. |
| Dólar con historial | Hoy todas las compras con precio están en pesos. Si aparece una en dólares, se pide la cotización. |
| Mano de obra por categoría | Un costo por hora alcanza para el costo por pieza; las categorías piden sueldos por persona. |
| Energía, gastos fabriles y de administración en pestañas separadas, con kWh | Una sola tabla de gastos con el tipo hace lo mismo. |
| Horas planificadas del mes y capacidad ociosa | Un número fijo de horas por mes evita que un mes flojo encarezca cada pieza, sin depender de la planificación. |
| Costo congelado al cerrar cada producción y recálculo | Se calcula con los valores del mes: el mismo resultado para Gerencia y mucho más simple. |
| Ciclos estándar, OEE, metas, costo estándar contra real (etapa 4) | Dependen de datos que hoy no existen (ciclos validados por matriz). |
| Margen por cliente y por pedido; stock valorizado; días de cobertura; reclamos cada 100 pedidos | Primero el margen por producto. Se suma si Gerencia lo pide al usar el tablero. |
| Siete filtros en todos los bloques y detalle al tocar cada número | Período y producto alcanzan para empezar. |
| Permisos por pestaña («cada área edita la suya») | Lo cargan Gerencia y Administración. |

## Reportes: versión chica

- Botón **«Descargar Excel»** en cinco pantallas, con el período o lo que se
  está viendo: Indicadores (resumen y costo por producto), Producción →
  Historial, Stock de productos, Materia prima (con planilla de conteo) y
  Pedidos.
- Excel usable: números y fechas como tales, una fila por registro, una hoja
  por tabla. Nombre: `NEXA_Produccion_2026-11.xlsx`.
- Los costos y precios sólo salen en el archivo de quien los puede ver.
- **Informe mensual en PDF:** la pantalla de Indicadores tiene una versión para
  imprimir (Imprimir → Guardar como PDF).
- Afuera: registro de descargas, envío automático por mail y los reportes de
  prioridad media y baja.

## Mail a Compras desde la casilla de Eduardo (a charlar con el cliente)

Hoy el aviso a Compras está programado pero no sale: falta elegir desde qué
dirección se manda. Eduardo pidió que le llegue desde su mail. Dos opciones:

**Opción A — Que salga de verdad desde la casilla de Eduardo.**
Carolina ve el mail como enviado por Eduardo, desde su dirección de siempre.
Hace falta:
1. La dirección de mail real de Eduardo (la del sistema, @nexa.com.ar, es sólo
   para entrar).
2. Que la persona que administra el dominio de la empresa (el de esa dirección)
   agregue tres datos de configuración que le pasamos nosotros. Es una tarea de
   unos minutos para quien maneja el dominio, y autoriza al sistema a mandar
   avisos en nombre de esa dirección.

**Opción B — Que salga de una casilla de avisos, con el nombre de Eduardo.**
Carolina ve «Eduardo González (NEXA)» como remitente, desde una dirección de
avisos del sistema. Si responde, la respuesta le llega a Eduardo. Hace falta:
1. La dirección de mail real de Eduardo (para las respuestas).
No hay que tocar nada del dominio de la empresa.

En las dos opciones el pedido también queda dentro del sistema, como hasta
ahora.

## Respuestas del cliente (22/12/2026)

1. **% de cada gasto para NEXA:** 50 %. Es el valor que propone el formulario
   al agregar un gasto; se puede cambiar en cada uno.
2. **Horas de máquina por mes:** 16 por día hábil. Si el mes no tiene horas
   cargadas, el sistema calcula 16 × días hábiles (lunes a viernes; diciembre
   2026: 23 días = 368 h). Ya no se arrastran las horas de un mes a otro. Si se
   cargan a mano para ese mes, mandan las cargadas.
3. **Precio de venta:** se carga en cada pedido, renglón por renglón, sin IVA:
   los pisos por m² y los accesorios por unidad (se guarda por pieza). También
   se puede cargar o corregir después, en «Editar pedido» → «Precios de venta»
   (queda en el historial). Indicadores usa el promedio de los renglones con
   precio de los pedidos del período; si ninguno lo trae, el precio de lista de
   Administración → Costos. El monto de pedidos toma el total del pedido o, si
   no lo tiene, la suma de sus renglones.
4. **Mail:** opción B (sin intervención del cliente). Remitente «Eduardo
   González (NEXA)» desde una casilla de avisos; las respuestas van a la
   casilla real de Eduardo (`MAIL_REPLY_TO`, configurada en Vercel; no se
   guarda en el repositorio). Falta la cuenta del servicio de mail con el
   dominio de avisos verificado.
5. **«Cinco correcciones previas»:** no se sabe cuáles son. Queda para
   preguntarle a Ignacio.
6. **Borrado:** se borran todos los pedidos y clientes (también los 4 de
   Alejandra y los 3 de MITRE PADEL), y además ahora las producciones y los
   movimientos de materia prima de prueba. Después el cliente manda el stock
   actualizado de pisos y de materia prima. Ver
   `scripts/borrar-datos-de-prueba.ts`.

## Preguntas abiertas

1. ¿Los feriados se descuentan de las horas de máquina? Hoy cuenta lunes a
   viernes; un mes con feriados se puede corregir a mano. — Gerencia.
2. La propuesta menciona «cinco correcciones previas» que distorsionan los
   indicadores, pero la lista no está en el documento. — Ignacio.
3. ¿Desde qué dominio sale la casilla de avisos del mail (opción B)? — Matías.

## Borrado de los datos de prueba (script listo, sin correr)

`scripts/poner-en-cero.ts`, revisado el 20/12/2026. Se agregó el caso de los
pallets de pedidos palletizados (08/12), que quedaban atados al renglón del
pedido. Se probó completo contra una copia local de la base: borró los 10
pedidos y los 9 clientes, dejó el stock de terminados en 0 con su ajuste de
inventario y el ledger cerró sin diferencias. **En Neon no se corrió.**

Se corre cuando Matías avise:

1. Simulación: `npx tsx scripts/poner-en-cero.ts` (no escribe nada; deja un respaldo).
2. Ejecución: `npx tsx scripts/poner-en-cero.ts --ejecutar --confirmar=CERO-<fecha de hoy>`.
3. Control: `npx tsx scripts/verificar-saldos.ts`.

Qué borra: pedidos (con renglones, despachos, piqueos, reservas y los
vínculos con tandas y producciones), reclamos, avisos de pedidos y todos los
clientes. Lleva a 0 el stock de productos terminados y pasa las cajas a baja.
No toca materia prima, producciones, tandas, recetas, costos ni usuarios.

Preguntas abiertas (responde Matías / el cliente):
- ¿Incluye los 4 pedidos que cargó Alejandra el 4 y 5/11 y los 3 de MITRE PADEL? Hoy el script borra todos.
- ¿Las producciones, tandas y movimientos de materia prima de prueba se borran
  ahora o cuando llegue el stock inicial de materia prima (como se habló el 10/12)?
