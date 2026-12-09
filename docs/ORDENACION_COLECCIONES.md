# Ordenación de productos en las colecciones

Decidido con David el 2026-12-09. Código en `src/lib/collection-order`, pantalla «Ordenación de productos»
(`/ordenacion-productos`), tablas `collection_order_runs` y `collection_order_groups`.

## Criterio

De arriba abajo, en cada colección:

1. **SuperOferta**: etiqueta `SuperOferta`.
2. **Oferta**: etiqueta `Oferta`.
3. **Proveedor Jofer**: `custom.proveedor_codigo` = 5. Solo el 5: «JOFER ENTREGAS DIRECTAS» (107) no cuenta.
4. **Todo lo demás.**
5. **Agotados que no se pueden comprar**: ninguna variante con stock, con control de stock y sin venta sin existencias
   (`DENY`). Un agotado que se puede pedir sin stock se queda en su grupo. Los borradores y los archivados (siguen dentro
   de las colecciones automáticas aunque no se vean en la tienda) también van aquí.

Un agotado en oferta va al final igualmente: no se puede comprar. Dentro de cada grupo se mantiene el orden que ya
tienen entre sí: la novedad no cuenta. El grupo se calcula en cada pasada; no se guarda en ningún metacampo.

`custom.prioridad` (el 20 que ponía el importador, «pendiente del criterio») dejó de escribirse el 2026-12-09
(opción A con David: el grupo se calcula, no se guarda). El tema no lo usa y ninguna colección lo tenía en sus reglas.
**Borrado de Shopify el 2026-12-10** con el visto bueno de David (definición y valores, `metafieldDefinitionDelete`).
Tenían valor 32.817 productos: 28.669 con 20 (el del importador) y 4.148 con prioridades heredadas de PrestaShop (40,
35, 30, 70, 1, 5, 15…). Copia de todos en `outputs/prioridad-2026-12-10/prioridad-valores-antes-de-borrar.json`.

No se ordenan: «Novedades» (orden por fecha), las colecciones internas (título con «(interna)», p. ej. «Bono de
bienvenida: aparatos (interna)», 32.803 productos) y las vacías.

## Cómo mueve

En Shopify el orden de una colección manual es una lista de posiciones: subir un producto baja a todos los que estaban
por encima. Por eso no se reescriben posiciones, sino que se calcula qué productos ya están bien colocados entre sí (la
subsecuencia creciente más larga) y se mueve solo el resto, cada uno justo detrás del que le precede en el orden
deseado (`planMoves`). Un producto que pasa a oferta o se agota es un solo movimiento. Con más de 3.000 movimientos se
reordena la colección entera, de arriba abajo.

`collectionReorderProducts` admite 250 movimientos por llamada y trabaja en segundo plano: cada tanda espera a que
Shopify termine (`job.done`). Después se vuelve a leer la colección: si aún queda algo fuera de sitio (porque la
colección cambió mientras), se repite, hasta 3 veces; si no, queda como error de la pasada y la siguiente lo arregla.
Comprobado en «arroceras» (3 movimientos) y «estufas» (33) el 2026-12-09: el orden quedó exactamente como el deseado.

Los productos que entran en una colección automática con orden manual se colocan al final, por debajo incluso de los
agotados, hasta la siguiente pasada.

## Cuándo

- **Cada noche a las 4:00 de Madrid** (`sincro-vicente-ordenacion-noche`, llamadas a las 2:00 y 3:00 UTC; solo actúa
  la de las 4). Encendida el 2026-12-09 tras la primera pasada completa (lanzada a mano a las 0:03 del 10-12 de
  Madrid: 1.037 colecciones, 738 reordenadas, 94 saltadas, 55.235 productos movidos, sin errores, 29 minutos).
- **A mano** desde la pantalla: todas las colecciones o solo unas (prueba, por handle).
- El trabajador (`sincro-vicente-ordenacion-trabajar`) corre cada minuto y no hace nada si no hay pasada. Cada llamada
  trabaja hasta 4 minutos y deja apuntado por dónde va. Solo hay una pasada en marcha a la vez y una llamada a la vez
  (turno reservado en `lease_until`). «Detener» corta también la tanda que esté trabajando.

## Fases de una pasada

1. **Productos**: lee todos los productos, también los archivados (etiquetas, proveedor, stock), y guarda su grupo
   (`collection_order_groups`). Unos 33.000, de 250 en 250: algo más de 1 minuto.
2. **Colecciones**: lista las colecciones, de pequeñas a grandes.
3. **Ordenar**: colección a colección.

## Informes y avisos

- Cada pasada deja un evento `ordenacion`/`pasada` en `mhd_sync_events` y una línea en el resumen diario.
- Correo si una pasada termina con colecciones en error o si falla entera.
