# 24 · Entrega en cajas o palletizada (pedido del cliente, 08/12/2026)

> «Tendríamos que agregar en el pedido inicial la opción obligatoria de entrega
> en caja o palletizado, dado que se puede entregar de las dos formas, pero el
> cambio a último momento genera el doble de trabajo y pérdidas.»

Matías: la cantidad por pallet es variable (280, 310, 550…), se puede elegir
pallet desde unas 200 baldosas, y tiene que quedar contabilizado para ese
cliente, sin cajas y con trazabilidad aunque no tenga etiqueta.

Migración 0019 (no destructiva): tipo `forma_entrega` y `pedido.forma_entrega`
(por defecto «en cajas» para lo cargado antes); en `caja`, `es_pallet` y
`pedido_linea_id`; parámetro `pallet_minimo_baldosas` = 200. Pruebas:
`tests/entrega-pallet.test.ts`.

## Cómo funciona

- **Pedido nuevo:** «¿Cómo se entrega?» es obligatorio: «En cajas» o
  «Palletizado». Palletizado se habilita desde 200 baldosas de pisos (los
  accesorios no cuentan); el mínimo se cambia en Administración → Parámetros.
  En «Editar pedido» se puede cambiar, salvo pasar a cajas cuando ya hay piezas
  producidas en pallet.
- **Planificación:** los pedidos palletizados tienen su marca y la tanda dice
  cuántas piezas van en pallet y para quién.
- **Operario:** en la tanda y durante la producción ve un cartel naranja: «N
  piezas van en pallet: no las pongas en caja», para qué cliente y que el resto
  va en cajas.
- **Al cerrar el turno o terminar:** de las piezas buenas, primero se completa
  lo de cada pedido palletizado de esa producción (por prioridad) como un
  **pallet del pedido**: cantidad exacta, sin caja ni etiqueta, con su partida.
  El resto va en cajas de 25 como siempre. Un pedido puede tener varias partes
  de pallet (una por turno).
- **Stock:** lo que está en un pallet cuenta para su pedido; no se le asigna a
  otro cliente al calcular qué falta producir.
- **Armado:** los pallets del pedido aparecen primero («Pallet P…»); se arman
  con su código y «Caja completa». Si otro pedido lee ese código, queda la
  alerta «pallet producido para otro pedido» y no suma.
- **Trazabilidad:** el pallet aparece como «Pallet» en la partida, y por
  cliente o por remito igual que una caja (partida → pallet → despacho →
  cliente). El pedido muestra sus pallets con cantidad, partida y estado.
- **Etiquetas:** los pallets no llevan etiqueta y no aparecen en Etiquetas.

## Preguntas abiertas (responde: Eduardo / David / Ventas)

1. **Mínimo para palletizar** (Eduardo): quedó en 200 baldosas, editable. ¿Es
   ese número?
2. **Pedido mixto** (Eduardo): si el pedido palletizado tiene accesorios, los
   pisos van en pallet y los accesorios en bulto como siempre. ¿Está bien?
3. **Un pallet físico** (David): hoy cada cierre de turno registra una parte
   del pallet; al armar se leen todas. ¿Necesitan numerar cada pallet físico
   (por ejemplo, dos pallets de 280 para el mismo cliente) o que un pallet
   lleve varios colores?
4. **Pedido palletizado cubierto con stock** (Eduardo): si ya hay baldosas en
   cajas y no hace falta producir, se arma con esas cajas. ¿Está bien, o hay
   que producir siempre para palletizar?
5. **Rótulo del pallet** (Eduardo): no lleva etiqueta de caja. ¿Quieren una
   hoja imprimible para el pallet (cliente, pedido, cantidad, partida)?
6. **Extra para stock en la misma tanda** (David): lo que se produce de más
   para stock va en cajas. ¿Así?
