# 25 · Correcciones después de la reunión del 10/12/2026

Fuente: «cambios nexa.docx» (comentarios después de la reunión con el cliente)
y las observaciones de Matías al recorrer el sistema.

Migración 0020 (no destructiva): `materia_prima.reemplazado_por_id` y
`composicion`; `retiro_mp.presentacion_id`; en `movimiento_maquina`,
`pasado_en`, `pasado_por_id` y `kg_pesado`; estado de compra `STANDBY`;
`compra_mp.urgente`. Los sobrantes registrados antes quedan marcados como ya
pasados (estaban en el depósito). Pruebas: `tests/cambios-10-12.test.ts`.

## Materia prima a pie de máquina

- **Retiro por bolsa exacta.** En «Llevar a pie de máquina» cada línea dice
  qué bolsa se lleva (bolsa de 25 kg, medida de 10 kg, bolsita de 300 g…) y
  cuántas; el sistema calcula los kilos. El master sale **sólo de las bolsitas
  ya armadas** en «Fraccionamiento de master» (la lista muestra «N armadas»); lo
  que no está en bolsita (un remanente de 62 g, por ejemplo) se lleva «En
  kilos».
- **Pie de máquina con las bolsas reales.** Si se llevaron bolsitas de 900 g,
  dice «4 bolsitas de 900 g» (ya no lo traduce a la bolsa de la receta). Lo
  suelto aparece aparte: «4 bolsitas de 900 g + 400 g sueltos».
- **Retiros abiertos:** el copolímero y el master van en renglones separados.
- **Cargar la tolva (operario):** elige de las bolsas que **realmente hay** a
  pie de máquina, más lo suelto en gramos o kilos (así se pueden cargar los
  62 g). Si lo cargado es la receta repetida (2 y 2 con una receta de 1 y 1),
  dice «✓ Es la receta × 2» y **no pide motivo**; se compara por kilos de cada
  material, así que da igual con qué bolsa se armó. Sólo pide motivo si no es
  un múltiplo exacto.
- **Sobrante con código automático.** Al terminar, el operario sólo indica los
  kilos: el sistema propone el código de esa mezcla (el mismo cada vez que se
  repite la mezcla) o crea el siguiente correlativo, p. ej. «411-sobrante
  COPOLIMERO 2240 P c/ Master negro 951». Se puede elegir otro de la lista. Sin
  código no se pierde el sobrante (antes los kilos se ignoraban en silencio).
- **El sobrante queda a pie de máquina** con su código. En «Stock a pie de
  máquina» aparece «Sobrantes a pie de máquina · pesar y pasar al stock
  general»: Materia prima lo pesa y lo pasa; si la balanza da distinto, pide
  motivo y la diferencia queda como ajuste.
- **Pausar y terminar:** una producción pausada se puede terminar sin
  reanudarla.

## Conteo físico

- El conteo **ajusta el stock siempre** (se sacó el tilde). El conteo del
  10/12 no se aplicó porque el tilde estaba sin marcar: el copolímero 2630 sigue
  en 3.800 kg en el sistema y se contaron 3.650 kg. Hay que volver a cargarlo.

## Materiales

- En el stock general, Eduardo (Supervisión) y Materia prima pueden **agregar**
  un material («+ Agregar material») y **editar** uno («Editar»: código,
  nombre, proveedor, reemplazado por, activo). Antes el alta estaba en Ajustes
  y la hacían sólo Supervisión y Gerencia.
- **Reemplazos:** un material reemplazado sigue activo mientras tenga stock y
  muestra «Reemplazado por X: usar hasta terminar el stock». No se puede dar de
  baja un material con stock.
- **Certificados:** el campo del ingreso dice «Link al certificado (carpeta de
  Drive donde lo sube Compras)», y en el detalle del material se puede pegar o
  cambiar el link después del ingreso («Pegar link de Drive»), con «ver
  certificado».

## Compras

- **Mail a Compras** cuando Materia prima pide material: le llega a todas las
  personas activas con perfil Compras, con el link al sistema. Usa Resend; hasta
  que se configuren `RESEND_API_KEY` y `MAIL_FROM` en Vercel no se manda nada
  (el pedido y el aviso en el sistema funcionan igual).
- **Urgente:** tilde al pedir (y al editar). Los urgentes van primero, con
  borde rojo y la marca URGENTE, también en el mail y en el aviso.
- **En standby:** estado nuevo, con «Entrega que promete el proveedor». Sigue
  contando como compra abierta.
- **Carolina (perfil Compras)** ve sólo el stock general de materia prima: sin
  movimientos, sin pie de máquina y sin lotes.

## Producción

- El aviso de pallet en la planificación dice «El resto (N), en cajas» sólo si
  hay resto.
- «Revisado / OK» cuenta cajas y pallets por separado: «(1 pallet)».

## Indicadores (primera versión)

Menú «Indicadores» para Gerencia, Administración y Supervisión; los montos
sólo para quien ve precios. Período: este mes, mes anterior, últimos 30 días
o fechas a elección.

- **Producción:** piezas, m², % de descarte, horas de máquina (de inicio a fin
  de cada producción, con pausas) y piezas por hora; por producto y por
  inyectora; rebarba, scrap y descarte en kg.
- **Materia prima:** consumo real de cada material (lo que salió de la tolva)
  contra lo que daría el peso por pieza, y su costo con el último precio por kg
  cargado en Compras. Si falta el precio de algún material lo dice: el total no
  está completo.
- **Mano de obra:** turnos, horas y piezas por operario. Sin costo: el sistema
  no tiene el costo de la hora.
- **Pedidos:** ingresados, m², unidades pedidas y despachadas; monto con el
  «total» del pedido cuando se cargó (hoy 3 de 10).

## Instructivos

`docs/entregables/NEXA - Instructivos por usuario.pdf` (fuente en
`docs/entregables/fuentes/instructivos/`): David, Daniela y Carolina, paso a
paso, con capturas de la copia local.

## Dónde se configuran los tipos de bolsa

Administración → Configuración → «Master y dosificación» (presentaciones:
bolsitas de master, bolsas de 25 kg, medidas). La receta de cada producto se
arma con esas presentaciones.

## Preguntas abiertas (responde: Ignacio / Daniela / Eduardo)

1. **Mail:** ¿desde qué dirección sale (p. ej. `avisos@` del dominio de NEXA)?
   Hay que crear la cuenta en Resend y validar el dominio. — Ignacio.
2. **Master sólo de bolsitas armadas:** hoy hay 10 bolsitas armadas en el
   sistema (todas del B4). Desde que esto se publique, para llevar master en
   bolsitas primero hay que registrar el fraccionamiento; si no, va «en kilos».
   ¿Está bien así o prefieren que avise sin bloquear? — Daniela.
3. **Medias bolsas en la carga:** el operario puede cargar media bolsa de 25 kg
   (pasos de ½); las bolsitas de master, sólo enteras. ¿Es así? — Eduardo.
4. **Certificados:** ¿Compras escanea y sube a una carpeta de Drive, y Materia
   prima pega el link? ¿O lo pega Compras? — Ignacio.
5. **Conteo del 10/12:** ¿lo vuelven a cargar con los mismos números o hacen
   uno nuevo? — Daniela.
6. **Indicadores · mano de obra:** ¿qué costo por hora de operario usamos
   (uno general o por persona)? Con eso se calcula el costo de mano de obra
   por pieza. — Ignacio / Gerencia.
7. **Indicadores · precios de venta:** los renglones del pedido no tienen
   precio; ¿cargan el total del pedido siempre, o conviene traer los precios
   del cotizador? — Ignacio.
8. **Datos de prueba:** se borran antes de arrancar la prueba, cuando manden el
   stock inicial de materia prima. Confirmar fecha. — Ignacio.
9. **Pallet desde 200 baldosas:** ¿Eduardo confirmó el mínimo? Se cambia en
   la configuración («pallet_minimo_baldosas»). — Eduardo.
10. **Código del sobrante:** el pedido decía que el operario elige el material
    y, si no existe, lo crea. Se hizo automático: el sistema arma el código con
    lo que se cargó en la tolva y el operario puede elegir otro de la lista.
    ¿Les sirve así? — Eduardo / Daniela.
11. **Indicadores · qué más incluir:** hoy muestra producción, consumo y costo
    de materia prima, turnos y pedidos. ¿Qué más quieren ver? — Ignacio /
    Gerencia.
