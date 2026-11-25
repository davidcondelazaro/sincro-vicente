# Altas de Garantía3 desde utils

Diseño acordado con David el 2026-10-30. Programado en modo test: reglas en `src/lib/garantia3.ts`, vuelta en `src/lib/garantia3-vuelta.ts`, pantalla en `/tienda/contratos-garantia3` y migración `20261030100000_garantia3.sql`. Sustituye, solo para la web de Vicente en Shopify, a los scripts PHP de Pladisel (copia en `theme-enterprise-vicente/reference/garantia3/`). Ziwwie sigue con esos scripts.

## Qué resuelve

La tienda ya vende las 9 ampliaciones de garantía como líneas del pedido, anidadas bajo su aparato, pero nadie pide el contrato. Utils lo pedirá a Garantía3, guardará contrato y PIN y avisará de cualquier anomalía. El lado de la tienda (ficha, carrito, cálculo del tramo) está en `theme-enterprise-vicente/docs/garantias.md`.

Lo histórico de PrestaShop queda fuera (decidido por David): no se revisa ni se migra.

## Flujo

Se apoya en el módulo de pedidos a MHD (`docs/PEDIDOS_MHD_FASE_1.md`), que ya trae los pedidos de Shopify y sus estados de MHD. No hay una lectura paralela de pedidos.

1. Tarea diaria: reutiliza «Actualizar desde MHD» sobre los pedidos exportados que lleven garantía.
2. Toma las líneas de garantía de `shopify_mhd_orders` y `shopify_mhd_order_lines`, en pedidos creados desde `garantia3_desde`, y crea una fila por unidad.
3. **Cuándo se pide (decidido por David el 2026-11-25):** cuando el cliente recibe el aparato y, si no consta la entrega, `garantia3_dias` (2) días después del estado **Enviado** de MHD (id 10, en `mhd_order_exports.mhd_status_payload`). Lo que llegue antes (`momentoDelAlta`). La entrega sale de la tarea de entregas (`mhd_order_deliveries`, estado `entregado`; en una recogida eso es la llegada a la tienda y no cuenta) o de Shopify (fecha de entregado del envío o, en recogida en tienda, el envío hecho). Mientras la fila espera por la regla del envío, cada vuelta vuelve a mirar la entrega y la adelanta si llega antes. Una garantía **comprada suelta** (sin aparato en el pedido, `sku_aparato` vacío; se vende así desde el 2026-11-15) se pide con el pago, el primer cobro hecho del pedido en Shopify (`fechaPago`, origen «Pago (garantía suelta)»).

   Antes eran 14 días desde Enviado, copiados de PrestaShop para no pagar contratos de pedidos devueltos (7 de 353). Se cambió porque el contrato, y con él el correo de Garantía3 al cliente, llegaba dos o tres semanas después de recibir el aparato. El reglamento de +2 y +3 da al cliente un año desde la compra para activarla. Una devolución con el contrato ya creado se anula (`anulacion_pendiente`).
4. Antes de llamar, vuelve a leer ese pedido en Shopify: la sincronización solo trae pedidos pagados y sin enviar, así que la copia local no refleja reembolsos posteriores. Si ya no procede, la fila se bloquea con su motivo.
5. Marca la fila como `enviando` y llama al proxy. Si el proceso se cae en ese punto, la fila queda dudosa y no se repite.
6. Guarda la respuesta en utils. No se escribe nada en Shopify.
7. Garantía3 manda al cliente el contrato y las instrucciones. El cliente activa después.

Con 14 días desde el envío, en PrestaShop acabaron reembolsados 7 de 353 contratos: por eso se mantiene ese criterio.

### Comprobaciones antes de llamar

- Pedido no cancelado y pagado, ni en Shopify ni en MHD (estado Cancelado, id 13).
- Quedan unidades vivas de la garantía y de su aparato (`currentQuantity`); en una garantía comprada suelta, solo de la garantía. Se mira línea a línea: un reembolso parcial de otro artículo no bloquea la garantía, al contrario que en PrestaShop.
- La línea es de Garantía3: su producto tiene el proveedor `GARANTIA3` en Shopify, o su SKU está en `GARANTIA3_EANS` (`src/lib/garantia3.ts`; respaldo para las líneas guardadas antes del 2026-11-14 y para el SKU antiguo de las 9 ampliaciones). El EAN es el código de barras de la variante (la consulta de pedidos lo guarda desde el 2026-11-14) o, si no lo hay, el de la tabla. El proxy no lleva lista de EAN.
- Solo se piden solas las ampliaciones +2 y +3 (los EAN de la tabla). Cover, Combi y Display, o una garantía sin código de barras, crean su fila ya **bloqueada** y mandan el aviso al momento, para pedir el contrato a mano: falta confirmar con Garantía3 que nuestro token los admite, desde cuándo cuentan los 7 días de Cover y Combi y el `promocode` de Display (ver `docs/GARANTIAS_DESDE_MHD.md`).
- Hay nombre, apellidos, email y teléfono.
- Modo producción. En modo test no se llama a Garantía3 por los pedidos reales.

## Ajustes del apartado

En `store_settings`, editables desde la pantalla de Garantía3:

| Clave | Valor | Inicial |
|---|---|---|
| `garantia3_modo` | `test` o `produccion` | `test` |
| `garantia3_dias` | Días tras Enviado si no consta la entrega | 2 (14 hasta el 2026-11-25) |
| `garantia3_emails_incidencias` | Correos de incidencias, propios del apartado | Ninguno: hay que rellenarlos |
| `garantia3_emails_resumen` | Correos de resúmenes, propios del apartado. Quien los recibe resuelve dudosos y anulaciones y revisa el cuadre mensual | Ninguno: hay que rellenarlos |
| `garantia3_desde` | Fecha de arranque: los pedidos anteriores se ignoran | Fecha de salida |

En **test** se hace todo el recorrido con una respuesta simulada y las filas quedan marcadas como prueba. Las filas de prueba no cuentan como contrato: al pasar a producción se procesan de nuevo. Si Garantía3 da un entorno de pruebas, se valora usarlo.

«Enviar pedido de prueba» (solo en test) crea un pedido con datos inventados (`#PRUEBA-…`, `cliente.prueba@example.com`), sin Shopify ni clientes. Con `GARANTIA3_TOKEN_TEST` lo manda al entorno de pruebas de Garantía3; sin él, la respuesta es simulada. Los pedidos reales nunca van al entorno de pruebas. Estas filas se borran al pasar a producción: nunca se piden de verdad.

## Datos

Tabla `garantia3_contratos`, una fila por unidad, con clave única (`shopify_line_id`, `unidad`), RLS y acceso con sesión:

- Pedido: id, nombre, línea, SKU y EAN de la garantía, SKU del aparato.
- Cliente: nombre, apellidos, email y teléfono normalizado.
- Plazo: fecha de Enviado y fecha prevista.
- Resultado: estado, motivo, modo, número de contrato (`transaction`) y PIN.

Tabla `garantia3_intentos`: cada llamada con su fecha, código HTTP y respuesta. En PrestaShop un acierto borraba el error anterior, así que el corte de febrero de 2026 no dejó rastro.

Estados: `espera`, `lista`, `enviando`, `creado`, `error`, `dudoso`, `bloqueado`, `anulacion_pendiente`, `anulado`.

## Llamada a Garantía3

Por el proxy `pladisel/proxy-garantia3.php`, que sale por la IP autorizada `93.189.94.124`. Las claves viven en Vercel (`GARANTIA3_PROXY_URL`, `GARANTIA3_PROXY_TOKEN`, `GARANTIA3_TOKEN` y `GARANTIA3_TOKEN_TEST`): utils manda el entorno y su token en cada petición y el proxy no los guarda. El proxy solo conoce las dos direcciones de Garantía3 (`webshop.bcwm.es` y `testwebshop.bcwm.es`, la de pruebas que aparece en su documentación). En el servidor solo queda `PROXY_TOKEN`.

Se envía `ean13`, `name`, `lastname`, `email`, `phone` y `note` con el número de pedido. Respuesta real en los 353 contratos: `{"data":[{"transaction":"…","pin":"…"}],"code":200,"message":"OK"}`. Solo se considera creado si hay `data[0].transaction` y `message` es `OK`. Una respuesta 200 sin esos datos es dudosa.

| Respuesta | Qué se hace |
|---|---|
| 200 válida | `creado` |
| 401 | `error`, aviso y se para la tanda. Repetir es seguro: no se creó nada |
| 404 | `error` y aviso: EAN no autorizado |
| 400 | `dudoso` y aviso: la documentación no aclara si es repetible |
| 503 `no_enviado` | `error`: se repite en la siguiente vuelta |
| 504 `resultado_desconocido` o cualquier otra | `dudoso` y aviso. **No se repite**: la API no evita duplicados y cada contrato se paga |

Un `dudoso` solo se resuelve a mano en pantalla, tras mirarlo en el portal.

### Datos del cliente

- Nombre y apellidos de la dirección de facturación y, si falta, de la de envío.
- Teléfono: PrestaShop añadía 34 o 351 sin mirar el número y dejó unos 30 de 353 con doble prefijo, espacios o paréntesis. Aquí se limpia y se deja un único prefijo.
- Sin teléfono: `bloqueado` y aviso.
- Venta a profesional: `name` = `-`, empresa en `lastname` y `#PRO#` delante en `note`. El campo Empresa de Shopify guarda el NIF, así que falta decidir de dónde sale el nombre.

## Correos

Decidido por David el 2026-10-30. Sin correo por contrato. Todos con `sendEmail` de `src/lib/email.ts` y el prefijo habitual.

| Correo | Lista | Cuándo |
|---|---|---|
| Incidencia | `garantia3_emails_incidencias` | Al momento |
| Resumen del día | `garantia3_emails_resumen` | Solo los días con actividad: contratos creados, bloqueados, próximos a pedirse y pedidos con garantía sin exportar a MHD |
| Resumen mensual | `garantia3_emails_resumen` | El día 1: totales del mes y CSV para cuadrar con la factura de Garantía3 |

Al cliente no se le envía nada: solo lo que mande Garantía3. Los recordatorios de activación se dejan en su mano; falta confirmar que los envían.

### Incidencias

Un aviso por incidencia, con `idempotencyKey`, para no repetirlo en cada vuelta:

- Error de token o IP (401): urgente. Es lo que pasó en febrero de 2026.
- Resultado dudoso.
- EAN no autorizado o respuesta no reconocida.
- Falta un dato del cliente.
- Devolución o cancelación de una garantía con contrato ya creado.
- La tarea diaria no ha corrido: una comprobación aparte avisa si pasan 48 horas sin vuelta. Los scripts antiguos dejaron de llamar sin que nadie avisara.

## Pantalla

En Tienda, «Contratos Garantía3». Qué garantías lleva cada aparato ya no se decide aquí: lo manda MHD y lo escribe el importador (`custom.garantias_tipos`, [GARANTIAS_DESDE_MHD.md](GARANTIAS_DESDE_MHD.md)); la pantalla «Productos con garantía» se quitó el 2026-11-17. La de contratos tiene:

- Ajustes y prueba de conexión (`?comprobar=1` del proxy).
- Listado filtrable por estado, con enlace al pedido.
- Acciones: reintentar un `error`, resolver un `dudoso`, procesar ya un pedido y marcar una anulación.
- Exportación CSV para cuadrar con las facturas.

Devoluciones: mientras no haya vía por API, la fila pasa a `anulacion_pendiente` y la pantalla prepara el correo a `info@bcwm.es`, como el listado antiguo.

## Tareas programadas

`pg_cron` llama una vez al día a una ruta protegida con `x-mhd-import-token`, como `/api/informes/diario`. Con unas 15 unidades en lo que va de 2026 no hace falta más frecuencia.

Hoy «Traer pedidos» y «Actualizar desde MHD» exigen sesión y el botón manual. Su lógica debe pasar a funciones comunes para que las use también la tarea, sin duplicarla.

## Respuesta de Garantía3 (2026-11-10)

Respuesta en línea a su correo del 2026-10-30. El correo no se guarda en el repositorio: lleva el token.

- **Token propio de la web**, ligado a la IP `93.189.94.124`. Si la IP cambia, el token deja de valer. Dirección: la misma de producción. Sustituye en `GARANTIA3_TOKEN` al token compartido de Pladisel.
- **Cuenta:** los contratos son del cliente final; la facturación queda para Manuel Agudo.
- **Portal:** las altas se ven bajo el usuario `webservice-mihogardigital@devel.local`, si Mihogardigital Electrónica Vicente ya tiene acceso a Webshop.
- **Correo al cliente:** dicen que se envía cuando el contrato está ACTIVO. Queda por aclarar quién le manda el contrato y las instrucciones de activación tras el alta, y en qué plazo.
- **`note`:** se puede enviar el pedido y además marca, producto, número de serie y precio. Falta saber con qué campos.

### Segunda respuesta (2026-11-11) y formulario de Webshop

Copia del formulario en `theme-enterprise-vicente/reference/garantia3/documentacion/Formulario de Webshop - Con y Sin AA.pdf`. Explica el formulario manual del portal, no la API.

- **Activación automática (AA):** solo si aparato y garantía van en la misma factura, como en nuestros pedidos, donde la garantía va anidada a su aparato. Con la casilla «Activar el contrato» marcada hay que dar categoría (un desplegable suyo), marca, modelo y precio del aparato. Telefonía e Informática exigen además IMEI o número de serie en la factura del aparato. Con AA, Garantía3 manda al cliente la confirmación y el contrato activado.
- **Sin AA:** el cliente activa a mano en `garantia3.es/activacion-extension-de-garantia-online/`. Es lo que hace hoy utils (y hacía PrestaShop): no envía esos datos.
- **Pruebas:** no hay token de pruebas. La primera alta es real; dándoles su número, generan un abono.
- **Sin respuesta:** nombres de los campos de AA en la API, lista de categorías, y cómo saber si un contrato se creó tras un corte. Ofrecen una videollamada.

Pendiente de esa respuesta:

- Las «instrucciones» que anuncian para documentación, pruebas y EAN, y lo que remiten a «más arriba» sobre duplicados: no venían en lo recibido.
- Token de pruebas. El 2026-11-10 `testwebshop.bcwm.es` ya conecta, pero rechaza el token de desarrollo de Pladisel (401). El token nuevo de producción funciona (comprobado el 2026-11-10).
- Anulaciones, facturación, reglamento de 3 años, reacondicionados y Portugal: los explicará Manuel Agudo.
- Si envían recordatorios de activación.

## Sin resolver en utils

- Recogida en tienda: cuenta la recogida por el cliente (envío hecho en Shopify) o, si no consta, los días tras Enviado, como el resto. Falta comprobar con un pedido real de dónde sale esa fecha en Shopify.
- Pedidos no exportados a MHD: hoy la exportación es manual y dejará de serlo (David, 2026-10-30), así que no llevan aviso, solo aparecen en el resumen.
- MHD no dice qué lleva cada envío: con varios envíos, cuenta el primer Enviado del pedido (y la tarea de entregas no sigue pedidos con varios seguimientos).
- La vuelta es diaria (10:00): una entrega detectada a mediodía se pide al día siguiente.
- Texto al cliente: la ficha dice «Te llegará el contrato por correo: actívalo en los 12 meses siguientes a la compra», sin plazo de llegada.
