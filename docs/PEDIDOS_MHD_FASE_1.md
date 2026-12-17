# Pedidos Shopify → MHD: fase 1

## Objetivo

Incorporar en Sincro Vicente un módulo independiente para revisar y exportar manualmente pedidos de Shopify a MHD, y para consultar después su estado en MHD.

## Decisiones acordadas

- Shopify se consumirá mediante la versión más reciente de su API con los permisos ya disponibles, sujetos a comprobación durante la implementación.
- El SKU de cada línea de Shopify corresponde al `codigo` de producto de MHD.
- El precio unitario enviado a MHD será el precio que figure en el pedido de Shopify, no una tarifa actual del catálogo. Se conservan separadamente subtotal de productos, descuentos, gastos de envío y total del pedido, junto con códigos y literales de promociones para auditoría futura.
- Los descuentos, portes y servicios adicionales se traducirán al formato que admita el endpoint `POST /orders` de MHD. La regla exacta se definirá después de revisar un pedido real de prueba y la documentación vigente de MHD.
- El operador seleccionará manualmente los pedidos a exportar en esta fase; no habrá exportación automática.
- La exportación debe guardar el identificador MHD, `id_transaccion` y cualquier otro identificador devuelto para cada pedido creado.
- Cada exportación enviará también `referencia_web` con la referencia comercial visible del pedido Shopify. MHD permite buscar pedidos por este campo.
- Se conservarán los intentos, respuestas y errores de exportación. En cada actualización de MHD se guardará la última respuesta de estados (`estado_cliente` y `arr_estados`) junto al pedido: MHD seguirá siendo la fuente de verdad y no se replicará un histórico de estados en registros propios.
- Las direcciones sólo se podrán exportar si país y provincia/distrito tienen una correspondencia válida con MHD. Se mantendrán mapeos para España y Portugal.
- Los estados se importarán desde MHD. Cuando MHD indique que un pedido se ha enviado, el flujo futuro actualizará Shopify en sentido inverso con el estado de envío y el número de seguimiento.

## Criterio inicial de elegibilidad

Un pedido podrá proponerse para exportación si:

1. Está pagado en Shopify.
2. No está cancelado.
3. No está ya enviado completamente en Shopify.
4. No tiene una exportación MHD correcta anterior.
5. Todas sus líneas tienen SKU y una dirección exportable a MHD.

Los pedidos no elegibles también se conservarán localmente, con el motivo de bloqueo visible.

## Controles imprescindibles

- Validar las líneas devueltas por MHD: `201` o `success=true` no bastan. En junio creaba un pedido vacío si un SKU no existía; desde agosto responde 400, pero se mantiene la comprobación.
- No reintentar automáticamente un envío cuyo resultado sea desconocido (por ejemplo, un corte de red tras enviar el `POST`). Podría duplicar un pedido en MHD.
- Antes de marcar un resultado como desconocido, consultar MHD por `referencia_web`; si existe un pedido, recuperar y guardar sus identificadores en lugar de volver a crearlo.
- Registrar el payload enviado y la respuesta recibida, con acceso limitado y datos personales minimizados en la interfaz.
- Mostrar separadamente el estado de Shopify y el último estado conocido de MHD.

## Observaciones y descuentos enviados a MHD

MHD no dispone de un campo estructurado equivalente a las promociones de
Shopify. Cada línea se enviará con su precio neto y los portes se enviarán por
separado. Para conservar la interpretación comercial del pedido, el campo
`observaciones` de MHD se compone así, omitiendo la línea que no tenga valor:

```text
Observaciones del pedido: [nota escrita en Shopify]
Detalle de los descuentos aplicados: [códigos, títulos o literales de Shopify]
```

### Aviso «Enviar todo junto» (desactivado)

**Desactivado el 17-10-2026 por decisión del usuario**, a la vez que se quitó el
interruptor del carrito en el theme. Hoy las observaciones llevan solo la nota
del cliente y los descuentos.

Qué hacía: si el pedido traía el atributo `Enviar todo junto` con valor `Sí`
(el carrito lo guardaba al marcar la casilla; en el admin se ve en «Detalles
adicionales»), añadía en línea aparte, justo después de la nota del cliente:

```text
El cliente pide que se envíen todos los artículos juntos.
```

La sincronización sigue leyendo `customAttributes` del pedido y guardándolo en
`source_payload`; las observaciones se recalculan en cada exportación a partir
de la nota original, así que el aviso no se duplica ni sustituye a la nota.

Para reactivarlo: volver a poner el interruptor en el theme y cambiar
`SHIP_TOGETHER_ENABLED` a `true` en `src/lib/mhd-order-notes.ts`; ajustar la
primera prueba de `tests/mhd-order-notes.test.mjs` (`npm test`).

## Correspondencias de provincias

Las correspondencias no se consultan en MHD durante cada exportación. Se
guardan en `mhd_order_province_mappings` y se resuelven por `país ISO + código
de provincia de Shopify`, obteniendo el identificador de provincia de MHD. Se
han cargado una vez las 52 provincias de España y las 20 regiones de Portugal.
Ceuta, Melilla, Canarias, Açores y Madeira permanecen registradas pero no se
pueden exportar porque MHD informa que no presta envío allí.

## Resultado de la exportación manual

Antes del envío se pide confirmación explícita. Cada llamada guarda una fila en
`mhd_order_exports` y un intento auditable en `mhd_order_export_attempts`, con
el payload, respuesta, HTTP y error si lo hubiera. Cuando MHD confirma el
pedido, la tarjeta muestra su número (`MHD #…`), la transacción y el estado.
Si la respuesta es ambigua o las líneas devueltas no coinciden, se marca como
resultado desconocido y se bloquea cualquier reintento automático para evitar
duplicados.

## Fuera de alcance por ahora

- Exportación automática.
- Cancelar o modificar en MHD un pedido que se cancele o cambie después en Shopify.
- Marcar automáticamente pedidos como enviados en Shopify.
- Automatizar acciones al recibir un estado de MHD.

## Pendiente para una fase futura

Si un pedido ya exportado se cancela o se modifica en Shopify, esta primera fase no transmitirá el cambio a MHD. Se debe definir con MHD si existe un mecanismo para cancelar o actualizar pedidos, y las reglas operativas para gestionar los casos ya procesados.

La actualización inversa hacia Shopify se diseñará cuando se conozcan y validen los estados MHD, el momento que representa realmente el envío y el formato de tracking disponible.

### Trabajo rescatado sin integrar (2026-11-02)

En la rama `rescate/pedidos-mhd-imagenes-2026-11-02` (commit `f340ad3`, también en GitHub) quedó trabajo que estaba sin commit en la carpeta local y que todavía no está en `main`:

- exportación de pedidos MHD con comprobación previa y vista previa (`src/app/api/mhd-orders/export/check` y `preview`, y cambios en `mhd-orders-page.tsx`);
- imágenes del importador y fotos sobre fondo negro (`scripts/preparar-fotos-negro.mjs` y `publicar-fotos-negro.mjs`);
- `docs/AUDITORIA_CATALOGO_2026-10-31.md` y ampliaciones de esta guía y de `SINCRONIZACIONES_MHD.md`.

Parte de una versión antigua de `main`: antes de usarlo hay que traerlo sobre la actual y comparar archivo por archivo. `delivery-options-sync.ts` ya está en `main` con otra versión. De esa rama hay que descartar `eeac6eb` (valoraciones del chatbot, ya en `main` como `1bd45a5`) y revisar `a145412` (relaciones de Icecat), que tiene el mismo título que `f38a527` de `main` pero otro contenido.

## Información por confirmar

- Esquema real de pedidos de Shopify y campos disponibles en un pedido de prueba.
- Documentación actual de estados MHD, incluyendo los valores y datos de seguimiento.
- Regla de conversión de descuentos, portes y servicios desde Shopify al payload MHD.
- Listado de países, provincias y distritos de MHD habilitados para España y Portugal.

## Hallazgo de documentación pública (2026-08-16)

La colección pública actual de MHD documenta `referencia_web` en `POST /orders` y como filtro exacto de `GET /orders`. Una respuesta de detalle también lo devuelve. Se usará como clave de reconciliación entre Shopify y MHD.

La documentación muestra estados de ejemplo `Registrado`, `Pagado`, `Pendiente de revisión` y `Cancelado`, dentro de `arr_estados`, con fecha. No documenta todavía un campo de transportista, número de seguimiento o un endpoint para actualizar estados; habrá que confirmarlo con MHD antes de diseñar la sincronización inversa de envío hacia Shopify.

## Hallazgo en el intercambio inicial con MHD (marzo-abril de 2026)

El correo de propuesta de MHD indica expresamente que, mediante API, se podrá
consultar de un pedido su **estado, factura y seguimiento**. También especifica
que el número de pedido web devuelto al dar de alta el pedido será la referencia
para consultar posteriormente seguimiento y facturas.

Es una señal relevante para la futura sincronización de envíos hacia Shopify.
Sin embargo, la respuesta actual de `GET /orders/:id` que hemos validado solo
incluye los estados y no expone todavía transportista, tracking, factura ni
detalle de expediciones. Antes de automatizar Shopify habrá que pedir a MHD:

- Endpoint y estructura exacta de seguimiento y factura.
- Transportista, número y URL de seguimiento.
- Tratamiento de envíos múltiples y la relación entre cada envío y sus líneas.
- Estado exacto que representa la expedición y si permite saber qué artículos
  han sido enviados.

## Evolución futura: app integrada en Shopify y reducción de datos locales

Cuando el circuito de exportación y consulta de estados esté consolidado, se
valorará trasladar este módulo a una app integrada en el administrador de
Shopify. En ese escenario, Shopify será la fuente operativa de los datos del
pedido: cliente, direcciones, NIF (campo fiscal del pago) y empresa, notas, descuentos, líneas,
SKU, cantidades, importes, portes, pago y estado de cumplimiento se leerán del
pedido de Shopify cuando se visualice o se vaya a exportar.

Supabase no deberá replicar el pedido completo. Conservará solamente la
información propia de la integración:

- La relación entre el pedido Shopify y el pedido/transacción de MHD.
- Correspondencias de países y provincias.
- Intentos de exportación, payload, respuesta y errores.
- La última respuesta de estados de MHD, incluido su `arr_estados` tal como se
  recibe.
- Una instantánea inmutable del pedido y del payload exactos enviados a MHD.

La instantánea de exportación es necesaria para auditoría: permite conocer qué
precio, dirección, observaciones y descuentos se transmitieron, incluso si el
pedido se modifica o cancela más adelante en Shopify. No se utilizará como
fuente habitual de visualización.

La futura actualización de envío en Shopify deberá crear o completar el
fulfillment correspondiente con transportista, tracking y URL. Solo se
implementará cuando MHD confirme de dónde obtiene esos datos y qué estado
representa exactamente la expedición.

## Respuesta de MHD (octubre de 2026)

MHD ha publicado la documentación en una URL nueva y ha resuelto la mayoría de
los puntos pendientes; el detalle está en [API_MHD.md](API_MHD.md):

- `GET /orders/:id` ya devuelve transportista, número y URL de seguimiento, y
  las facturas (`arr_facturas_info_full`, enlaces permanentes).
- La lista de estados está en `GET /order-states`. `Enviado` es el id 10.
- MHD no puede indicar qué productos van en cada envío si hay varios.
- Las cuatro propiedades de seguimiento se unificarán en una (avisarán).
- `precio` y `portes` de cada línea son **unitarios**. La exportación actual
  pone el total de portes en la primera línea, así que se multiplica si esa
  línea tiene más de una unidad. Hay que corregirlo.

### De dónde sale el porte por unidad

Desde el 9-10-2026 los portes de Shopify no son una tarifa fija: los calcula el
servicio de envío `src/app/api/shopify/portes/route.ts` (CarrierService),
documentado en `theme-enterprise-vicente/docs/opciones-entrega.md`:

- Cada aparato lleva el metacampo de producto `custom.opciones_entrega` (JSON
  con las mismas claves que MHD: `gastos_envio_peninsula_particulares`,
  `gastos_envio_baleares_particulares`,
  `gastos_envio_portugal_baremo_1_particulares`,
  `gastos_envio_portugal_baremo_2_particulares`, `subida_puerta_particulares`,
  `retirada_usado_particulares`, `instalacion_particulares`).
- La zona sale de la dirección de envío: península; Baleares (`PM` / CP 07);
  Portugal baremo 1 (CP 2200-2499 y 3000-4999) o baremo 2 (resto, salvo 9000+).
- Portes del pedido = suma de (porte del aparato en esa zona × cantidad).
  Aparato sin metacampo: 0 €.

Por tanto, el `portes` de cada línea en MHD es el valor de ese metacampo para
la zona del pedido, por unidad. El pedido de Shopify solo guarda el total de
envío, sin desglose, así que hay que leer el metacampo y comprobar que la suma
(porte × cantidad) coincide con el envío cobrado. Si no coincide (por ejemplo,
porque el metacampo ha cambiado desde la compra o hay un descuento en el
envío), no se exporta sin revisión. En la recogida en tienda los portes son 0.

### Servicios y garantías

Los servicios (`SUBIDA-*`, `RETIRADA`, `INSTALACION-*`) van como líneas anidadas
bajo su aparato (`lineItemGroup.variantSku`). En MHD no son productos: se
convierten en `subida`/`precio_subida`, `retirada`/`precio_retirada` e
`instalacion`/`precio_instalacion` de la línea del aparato, con el precio
unitario pagado (MHD lo multiplica por la cantidad).

- La tienda no permite separar servicios y unidades: un servicio lleva siempre
  las mismas unidades que su aparato. Si no coinciden, el pedido se bloquea.
- La instalación incluye la subida: si llegan las dos a la vez, se bloquea.
- **Garantías de Garantía3** (desde el 2026-11-15; antes no se enviaban): van a MHD
  como un producto más, con su código de MHD (el SKU), su precio y sin portes, estén
  anidadas a un aparato o compradas sueltas. Se reconocen por el proveedor `GARANTIA3`
  (o por el SKU antiguo de las 9 ampliaciones, que se traduce a su código de MHD). Lo
  acordado con MHD (David): sin vínculo con el aparato, en orden, y cada garantía
  distinta una sola vez con la suma de sus unidades. Va detrás del primer aparato que
  la lleva; las sueltas, al final. MHD las acepta sin existencias y en un pedido que
  solo lleve garantías. Se bloquea el pedido si una garantía no tiene código de MHD o
  si la misma garantía va con dos precios. Ver `docs/GARANTIAS_DESDE_MHD.md`.
- Cualquier otra línea anidada que no sea un servicio no es de MHD y no se envía.

Implementado en `src/lib/mhd-order-lines.ts`, que usan la sincronización (para
calcular la elegibilidad y mostrar el motivo de bloqueo), la exportación y el
servicio de portes (zonas). La comprobación de la respuesta de MHD solo compara
los aparatos y garantías enviados, por código y unidades.

### Seguimiento y facturas en la actualización de estados (10-10-2026)

«Actualizar desde MHD» guarda en `mhd_order_exports.mhd_status_payload`:

- `respuesta_mhd`: **la respuesta completa** de `GET /orders/:id` tal como
  llega, para no perder ningún campo que MHD añada. Es la última consulta; no se
  guarda histórico.
- `estado_cliente`, `id_estado_cliente` y `arr_estados`.
- `seguimiento`: lista de `{ carrier_code, carrier_name, tracking_number,
  carrier_url, zip_code }`, juntando las cuatro propiedades de MHD sin repetir
  números (se prefiere el enlace de `arr_seguimiento_info`). Cuando MHD las
  unifique, solo cambia `trackingFrom` en `src/lib/mhd-order-status.ts`.
- `facturas`: lista de `{ url_factura, nombre_factura }` de
  `arr_facturas_info_full` (o del antiguo `arr_facturas_info`).

La tarjeta del pedido muestra el transportista y el número de seguimiento con
su enlace, y los enlaces a las facturas.

**Facturas en Shopify (4-11-2026).** Cada lectura del pedido en MHD (botón
«Actualizar desde MHD» y tarea diaria de Garantía3, las dos por
`refreshMhdStatuses` en `src/lib/mhd-order-sync.ts`) escribe las facturas en el
metacampo de pedido `mhd.facturas` («MHD · Facturas», **lista de enlaces**,
hasta 128, fijada en la ficha: se ve «Factura T13/3» y abre el PDF con un clic)
con `metafieldsSet`. El número de cada factura (T13/3) sale del nombre del PDF. De
ahí las toman el equipo, Elvi (solo para saber si hay factura; el enlace nunca
lo da en el chat) y el helpdesk de Aligeria; mostrarlas en la cuenta del
cliente queda para una extensión de app.

- **Cambio del 2-12-2026 (David):** hasta ese día era `mhd.facturas`, JSON
  `[{ "url", "nombre" }]`, que no se podía abrir con un clic. Se creó el de
  enlaces, se rellenaron los 15 pedidos con factura y se borró el JSON con sus
  valores. La definición la crea `scripts/crear-metacampos-pedido-mhd.mjs`.
- **Cambio del 4-12-2026 (David):** la lista de URL (`mhd.facturas_enlaces`)
  solo enseñaba la dirección larga. Se pasó a `mhd.facturas`, tipo lista de
  enlaces (`[{ "text": "Factura T13/3", "url" }]`); Shopify no deja cambiar el tipo
  de un campo, así que es un campo nuevo. Se rellenaron los 39 pedidos exportados
  desde la base (sin leer Shopify). Elvi, el helpdesk y sincro pasaron a usarlo
  ese mismo día, y `mhd.facturas_enlaces` se borró con sus valores.

- Solo se escribe si la lista cambia respecto a la última escrita, que se guarda
  en `mhd_status_payload.facturas_en_shopify`. No se lee el metacampo en
  Shopify (cero llamadas extra) y, si alguien lo corrige a mano, se respeta
  hasta que MHD cambie sus facturas.
- Si MHD no devuelve facturas no se toca el campo: no se borra lo que haya.
- Si Shopify falla, el error sale en la lista de errores de la actualización y
  se reintenta en la siguiente lectura.
- Requiere `write_orders` (concedido, comprobado el 4-11-2026).

El seguimiento sigue sin escribirse en Shopify desde aquí: va con «Marcar como
enviado».

**Número de MHD en Shopify (1-12-2026, David: «queremos ese dato… llevarlo a
Shopify y al helpdesk»).** Código en `src/lib/mhd-order-ref.ts`. Cada lectura de
estados (`refreshMhdStatuses`) escribe en el pedido de Shopify:

- `mhd.pedido_enlace` («MHD · Pedido», tipo enlace, **filtrable**, desde el
  4-12-2026): se ve el número que conoce la gente, `id_transaccion`
  (W261201064220), y abre la ficha en el panel de MHD con el id interno,
  `https://www.mihogardigital.es/panel/#/pedidos/64220` (pide usuario de MHD).
  Se busca por él en el admin de Shopify y desde el helpdesk con
  `metafields.mhd.pedido_enlace:"W261201064220"` (busca por el texto; distingue
  mayúsculas).
- Del 1 al 4-12-2026 eran dos campos, `mhd.pedido` (texto, filtrable) y
  `mhd.pedido_url` (URL). Al ver que el tipo enlace también se puede filtrar,
  se borraron los dos con sus valores el 4-12, después de publicar el helpdesk
  (commit 320c50b) y sincro con los campos nuevos.

Como las facturas: solo si cambia respecto a lo último escrito
(`mhd_status_payload.pedido_en_shopify`, `{ id, numero }`), sin leer Shopify.
Al reexportar un pedido se borra ese registro y se escriben los números nuevos.
Los pedidos ya exportados se rellenan solos en las primeras pasadas: como mucho
40 escrituras por pasada para no alargar la tarea. Sin número W, el texto del
enlace es «MHD 64220». Las definiciones (fijadas en la ficha del pedido) las crea
`node --env-file=.env.local scripts/crear-metacampos-pedido-mhd.mjs --aplicar`
(sin `--aplicar` solo dice qué haría). Lo lee el helpdesk de Aligeria.

**Correo de factura (4-11-2026).** Código en `src/lib/mhd-invoices.ts`.

- **Sin facturas en la confirmación de envío (David, 2-12-2026).** Hasta ese día
  «Marcar como enviado» releía MHD y metía la factura en la «Confirmación de
  envío» si ya existía (casi nunca: MHD la emite días después). Se quitó, del
  código y de la plantilla del tema (también aplicada en el admin de Shopify):
  las facturas van siempre en su propio correo.
- `mhd_order_exports.facturas_cliente` guarda las facturas que el cliente ya ha
  recibido (`via: "correo"`; las `via: "envio"` antiguas siguen contando).
- **Correo de factura:** sale cuando hay una factura que el cliente no ha
  recibido, porque se marcó el envío sin avisar o porque llegó después. Se
  comprueba al marcar el envío y en cada «Actualizar desde MHD» o tarea diaria.
  Solo en pedidos cuyo envío se ha marcado desde sincro-vicente. Un botón
  «Descargar factura T13/3» por factura y «Ver mi pedido» (`statusPageUrl`). El
  diseño es el de las notificaciones de la tienda (cabecera, ayuda y pie, sin
  teléfono). Remitente `EMAIL_FROM_CUSTOMER` (por defecto
  `soporte@mail.electronicavicente.com`, la entrada del helpdesk) y respuestas a
  esa misma dirección.
- **Interruptor:** `store_settings.factura_correo_activo` (apagado de serie) y
  `factura_correo_desde` (fecha ISO de corte). Sin fecha no se envía nada, y los
  pedidos exportados a MHD antes de esa fecha nunca reciben el correo. Los de
  PrestaShop no pasan por `mhd_order_exports` y tampoco.
- Límite: si el envío se marca en el admin de Shopify y no desde sincro-vicente,
  no hay correo de factura (no se sabe si el cliente fue avisado).
- Varias facturas: se envían todas las nuevas en un correo; qué hacer si MHD
  manda rectificativas se verá cuando ocurra (David, 4-11-2026).
- **Plazo real (David, 17-11-2026):** MHD emite la factura unos 5 días después del
  «Enviado». No llegará casi nunca en la confirmación de envío: lo normal será el
  correo de factura, así que hay que encenderlo para que el cliente la reciba. En
  EV61690 (#62671, enviado el 17-11) aún no había factura.
- **Sin facturas por la API (1-12-2026).** Hasta el 1-12 ningún pedido ha traído
  `arr_facturas_info_full` ni `arr_facturas_info` en `GET /orders/:id`. MHD
  reconoce que esa parte «no estaba funcionando bien» y dice que ya está
  corregida, pero leídos en directo ese día los 28 pedidos vivos seguían sin
  facturas. Por decisión de David, el correo de factura está **apagado**
  (`factura_correo_activo = false`, sin tocar el corte del 14-11) hasta revisar
  con él la primera factura real. Mientras esté apagado no se envía nada ni se
  marca nada en `facturas_cliente`; al encenderlo saldrán de golpe todas las
  pendientes desde el corte.
- **Facturas llegadas (2-12-2026).** Desde el 2-12 MHD ya manda las facturas:
  16 en 15 pedidos, con el logotipo de mihogar digital (MHD lo cambiará al de
  Electrónica Vicente; el PDF se genera en cada descarga del enlace, público y sin
  sesión). Decidido con David ese día: el correo de factura lleva solo las
  facturas nuevas de cada vez (no repite las anteriores), **sin adjuntos** (un
  botón de descarga por factura; se probó adjuntar y se descartó), avisa de que
  «podrías recibir más facturas en relación con este pedido» y sale de
  `soporte@mail.electronicavicente.com`, que también recibe las respuestas (el
  helpdesk).
- **Correo de factura encendido (3-12-2026, 23:45 Madrid).** Ese día se volvieron a
  descargar las 16 facturas y todas salían ya con el logotipo de Electrónica
  Vicente, el mismo en las 16. David encendió el correo (corte del 14-11 sin
  tocar; se cambió `factura_correo_activo` directamente en la base). En la lectura de las 23:52 salió
  el correo de 8 pedidos (EV99348, EV99349 con dos facturas, EV99350, 52, 53, 54, 55
  y 58). Lo enviado queda en
  `mhd_order_exports.facturas_cliente` (enlace, fecha, vía y id de Resend); no se ve
  en Shopify ni en utils.
- **Factura en cuanto llega (4-12-2026).** Hasta entonces el correo esperaba a que
  sincro-vicente marcara el envío en Shopify, y las recogidas en tienda (EV99344,
  45, 51), que se cierran a mano, nunca lo habrían recibido. David decidió que la
  factura se mande en cuanto MHD la da, sea cual sea el estado del pedido. Única
  excepción: pedidos cancelados en Shopify (se mira la copia local y, antes de
  enviar, el propio Shopify). Caso: EV99357, recogida en Yois, cancelada y devuelta
  por Daniel el 3-12 a petición de la clienta, con la factura de MHD (T13/14) ya
  hecha; no recibe correo y hay que pedir a MHD el abono. Publicado el 4-12 a las
  00:10; en la lectura de las 00:12 salieron los 12 que faltaban (EV99344, 45, 51,
  56, 59, 60, 61, 62, 64, 65, 71 y 73) y EV99357 quedó fuera.

### Marcar como enviado en Shopify (10-10-2026, en pruebas)

Formulario manual en la tarjeta del pedido (`POST /api/mhd-orders/fulfill`):

- Si MHD está en Enviado, En tránsito o Finalizado (ids 10, 11, 12) y ha dado
  seguimiento, el formulario sale relleno con sus datos; si no, vacío (sirve
  para pruebas o si MHD no da seguimiento). En los dos casos se puede corregir.
- **Transportista**: texto libre, cualquier agencia.
- **Números de seguimiento**: uno o varios, cada uno con su **enlace opcional**.
  Shopify empareja números y enlaces por posición, así que van en todos o en
  ninguno. Sin enlace, Shopify solo enlaza el seguimiento si reconoce el
  transportista; si no, muestra el nombre y el número.
- Los enlaces deben ser direcciones `http(s)` válidas.
- Se envía **todo el pedido** (MHD no indica qué productos van en cada envío),
  un fulfillment por ubicación con todos los números de seguimiento. La
  recogida en tienda no se toca.
- «Avisar al cliente por correo» viene desmarcado: con él marcado, Shopify manda
  su correo de envío.
- El resultado se guarda en `shopify_mhd_orders.shopify_fulfillment_payload`
  (seguimiento enviado, el que dio MHD y los fulfillments creados) y el pedido
  queda como `FULFILLED`.
- Requiere el permiso `write_merchant_managed_fulfillment_orders` en la app de
  Shopify.

### Variantes y artículos sin envío (30-10-2026)

Cada variante con SKU es un artículo independiente para MHD, sea del producto
que sea: basta con que su SKU exista allí. La tarjeta regalo es el primer caso
(`10153333` a `10153337`). Lo que cambia el tratamiento no es ser tarjeta, sino
`requiresShipping = false` en la línea de Shopify, y las líneas sin envío:

- Se exportan con su precio y portes 0 €, solas, varias o con otros artículos.
- No cuentan para el estado de envío. Shopify cumple sola las tarjetas regalo y
  deja «parcial» un pedido con un aparato sin enviar; aquí se guarda como
  pendiente (`estadoDeEnvio`), y como enviado si ya salieron todas las líneas
  con envío. La etiqueta del admin de Shopify no se puede cambiar.
- Si ninguna línea requiere envío, Shopify no pide dirección de envío y el pedido
  llega sin ella. Entonces `envio` lleva la dirección de facturación, con los
  mismos requisitos que cualquier otra (NIF según «NIF y empresa», provincia con envío en
  MHD). Si hay algo que enviar, se usa la dirección de envío de siempre.
- La sincronización los trae con `delivery_method:none`, porque Shopify los da
  por enviados, y `fulfillment_status:partial`.

Si un SKU no existe en MHD, responde 400 y no crea el pedido: queda como fallido, con
su respuesta a la vista. Las líneas sin envío van con portes 0, y falta confirmar que
MHD los acepta (ver [API_MHD.md](API_MHD.md)).

### Recogida en tienda (14-11-2026)

Confirmado con el cliente: el pedido se manda a MHD con la dirección del punto de
recogida como dirección de envío. Solo en lo enviado a MHD; el pedido de Shopify no
se toca.

- **Origen de los datos:** la tienda sale de Shopify, nunca escrita en el código. Es la
  ubicación de destino del pedido de preparación con método `PICK_UP`
  (`fulfillmentOrders › destination › location`), con su dirección, provincia, país y
  teléfono. No sirve `assignedLocation`: es de donde sale el stock (en el pedido de
  prueba EV61500, el Almacén MHD). Hoy son
  Electrónica Vicente y Yois, en Burgos (`direccionDeExportacion` en
  `src/lib/mhd-order-lines.ts`).
- **Envío:** de nombre, la tienda; de apellidos, el nombre y el teléfono del cliente; el
  teléfono, el de la tienda. El NIF, siempre un espacio en blanco (`NIF_VACIO`): el del
  cliente va solo en facturación (David, 14-11-2026; ver «NIF y empresa»).
- **Facturación:** la del cliente.
- **Observaciones:** empiezan por «Pedido para recoger en tienda: <tienda>.».
- **Portes:** 0,01 € en todas las líneas (ver «Portes mínimos»).
- **Servicios** (subida, instalación, retirada): no se bloquean y se envían tal cual.
  El cliente los elige al final y aún no hay forma de evitarlos en la web.
- **Aviso al cliente (David, 14-11-2026): manual por ahora.** Cuando el pedido llega a
  la tienda, el dependiente lo marca en Shopify como «Listo para recoger» (Shopify
  manda el correo al cliente) y, al entregarlo, como recogido. No se automatiza
  porque no sabemos qué señal da MHD: el seguimiento llega al salir del almacén
  (estado 10), no al llegar, y no sabemos si la entrega en tienda es el estado 12
  «Finalizado» ni si hay agencia con seguimiento (el almacén también está en Burgos).
  Queda preguntárselo a MHD.
  _Actualizado el 20-11-2026: sí hay agencia con seguimiento (ON TIME en EV99345) y MHD
  no pasa a «Finalizado» al entregar. Se automatiza leyendo la página del transportista:
  ver «Entregas y recogidas (20-11-2026)»._

### Portes mínimos (14-11-2026)

MHD no acepta portes 0: con un código válido devuelve 400 «Error en la propiedad
`portes`» (pedido de prueba EV61500). Toda línea con portes 0 (recogida, tarjetas
regalo y productos sin envío, aparatos sin datos de portes) se manda con 0,01 €. La
comprobación con lo cobrado en Shopify se hace antes, con los portes reales.

### NIF (14-11-2026)

MHD exige el NIF en la dirección de envío y en la de facturación, aunque su
documentación no lo marca como obligatorio. Con el NIF vacío en las dos devuelve 400
con dos errores (pedido de prueba EV61599): «No se ha enviado el NIF/CIF de la
dirección de envío» y «No se ha enviado el NIF/CIF de la dirección de facturación».
En EV61500 no salió porque llevaba el NIF del cliente en las dos; no es un cambio de
MHD. En las recogidas también se pide.

Solución (David, 14-11-2026): si el pedido no trae NIF, se manda un espacio en blanco
(`NIF_VACIO`) en las dos direcciones y se avisa en pantalla. En la recogida, el NIF de
envío es siempre el espacio, con o sin NIF del cliente. **MHD lo acepta**: EV61599
entró como #62670 (W261114062670) con `nif_envio` y `nif_facturacion` = " ".

### NIF y empresa (18-11-2026)

Desde el 18-11-2026 el pago tiene un campo propio para el NIF, activado por soporte de
Shopify en acceso anticipado. Sale en «Información adicional», es opcional y aparece
en España y Portugal. «Empresa» vuelve a ser la empresa: antes se usaba para el DNI.
La lógica está en `src/lib/mhd-order-fiscal.ts`, con pruebas en
`tests/mhd-order-fiscal.test.mjs`. Decisiones de David:

- **De dónde sale el NIF.** De `Order.localizedFields`, la primera clave que empiece
  por `TAX_CREDENTIAL_` (`_ES`, `_PT`…). La lectura de pedidos lo pide en la consulta
  y queda en `source_payload`. Si no lo hay, vale lo escrito en «Empresa» (facturación
  y, si no, envío) cuando tiene forma de DNI, NIE, CIF o NIF portugués. Eso cubre los
  pedidos y las direcciones guardadas de antes. Si no hay NIF, va el espacio
  (`NIF_VACIO`) y se avisa.
- **Dónde va el NIF.** Siempre en facturación. En envío va el espacio, también en la
  recogida. La única excepción es cuando la facturación no se puede mandar (dirección
  incompleta o provincia sin envío): entonces el NIF va en envío para no perderlo.
- **Empresa en facturación con NIF.** Va de `nombre_facturacion` y los apellidos
  quedan vacíos (`APELLIDOS_EMPRESA`; si MHD los rechaza, se pasa a un espacio). En
  observaciones queda «Facturar a: Empresa (NIF …). Contacto: Nombre Apellidos.».
- **Empresa en facturación sin NIF.** La factura va a nombre de la persona y la
  empresa solo consta en observaciones.
- **Empresa en la dirección de envío.** Va a observaciones. Si es la misma que la de
  facturación no se repite: Shopify copia el envío en la facturación cuando el cliente
  no pide otra dirección.
- Comprobado el 18-11-2026 con EV99346 (prueba, exportado como #62879 y cancelado):
  `localizedFields` llega con el permiso actual (`TAX_CREDENTIAL_ES`, título «DNI/NIF»)
  y MHD acepta `apellidos_facturacion` vacío. Guardó `nombre_facturacion` = la empresa,
  `nif_facturacion` = el NIF, `nif_envio` = " " y las observaciones tal cual.
- Portugal (visto el 18-11-2026 con envío a Oporto, sin terminar el pedido): sale el
  mismo bloque con el campo «NIF/IVA». La clave no se ha visto en un pedido (se espera
  `TAX_CREDENTIAL_PT`); el código acepta cualquier `TAX_CREDENTIAL_*`.
- Los correos de Shopify no tienen acceso a este campo (probado en el tema, ver
  `docs/CUSTOMIZACIONES_THEME.md` › NIF en el pago).

### Cancelados en MHD (14-11-2026)

Cuando MHD cancela un pedido (estado 13), la lectura de estados (`refreshMhdStatuses`)
lo cancela también en Shopify (decisión de David). Esa lectura no va en la vuelta de
cada 30 minutos (que es solo de catálogo): corre en la tarea diaria de Garantía3
(pg_cron `sincro-vicente-garantia3-vuelta`, 9:00 UTC) y con «Actualizar desde MHD» en
Pedidos MHD. Encendido el 14-11-2026 con corte 2026-11-14T16:04:05Z.

- **Sin reembolso:** `refundMethod: { originalPaymentMethodsRefund: false }`. El
  reembolso se hace a mano; la nota interna lo recuerda: «Cancelado en MHD (pedido
  #N). Reembolso pendiente, a mano.».
- **Con aviso al cliente:** `notifyCustomer: true`, el correo de cancelación de Shopify.
- **Con reposición de stock** (`restock: true`), al Almacén MHD; la sincronización de
  stock lo corrige igualmente.
- **No se cancela** si MHD tiene otro pedido vigente con la misma referencia (se
  reexportó), ni si Shopify ya lo tiene cancelado.
- **Una sola vez por pedido:** el resultado se guarda en
  `mhd_status_payload.cancelacion_shopify` (`{ at, ok, job, error }`) y no se
  reintenta, para no repetir un error en cada lectura. Un fallo sale en los errores
  de la vuelta.
- **Interruptor** en utils (`store_settings`): `cancelar_en_shopify_activo`, apagado,
  y `cancelar_en_shopify_desde`, el corte. Solo cuentan las cancelaciones de MHD a
  partir de esa fecha; así no se tocan las antiguas (#1003) ni las de prueba
  (EV61500, EV61599).

La cancelación en Shopify no se puede deshacer.

### Descuentos de pedido y total (17-11-2026)

EV99344 se exportó a 104 € con el cupón 5VICENTE (5 % del pedido, 98,80 € cobrados): se
usaba `discountedUnitPriceSet`, que solo descuenta los descuentos de línea. MHD lo canceló.

- **Precio neto:** cada línea va con su precio original menos lo que Shopify le ha
  repartido de cada descuento (`discountAllocations`), también los cupones de todo el
  pedido. Así productos, servicios y garantías llevan su parte, como en Shopify
  (`precioNetoUnitario`). MHD solo admite precio por unidad: con varias unidades y un
  reparto que no divide exacto se redondea al céntimo.
- **El total tiene que cuadrar** (decisión de David): lo que recibe MHD (productos,
  servicios, garantías y portes, antes del mínimo de 0,01 €) tiene que sumar
  exactamente `currentTotalPriceSet`. Si no, el pedido no se exporta («El pedido para
  MHD suma X y en Shopify se cobraron Y: revisar antes de exportar») y entra en el
  aviso de pagados sin exportar.
- **Cupón de envío** (gratis o rebajado; `currentShippingPriceSet` ya viene con el
  descuento): los portes de cada producto se rebajan en proporción hasta sumar lo
  cobrado (`rebajarPortes`), con aviso «Portes rebajados por descuento de envío».
  Todo en céntimos enteros: los céntimos sueltos van a las líneas de menos unidades;
  si no se puede llegar exacto (p. ej. 15,01 € entre 3 unidades iguales) o se cobró
  más de lo que dicen las fichas, se bloquea. Los portes a 0 pasan luego al mínimo de
  0,01 €.

### Reexportar un pedido que MHD canceló (17-11-2026)

MHD no deja repetir la `referencia_web` aunque el pedido anterior esté cancelado («Ya
existe un pedido con esa referencia web»). Si todo lo que hay en MHD con la referencia
está cancelado, se usa la siguiente libre: `EV99344-2`, `-3`… y queda en
`mhd_order_exports.mhd_reference_web` (`referenciaParaExportar`).

Pasos (EV99344 → #62863, `EV99344-2`, 98,80 €):

1. Antes de la siguiente lectura de estados, marcar
   `mhd_status_payload.cancelacion_shopify` con `ok: false` y un `omitido`, para que
   no se cancele en Shopify.
2. Corregir lo que falló y traer de nuevo el pedido (tarea `?tipo=pedidos`).
3. Poner la fila de `mhd_order_exports` en `ready`.
4. Exportar con el botón o con la tarea `?tipo=exportar&pedido=EV…` (cabecera
   `x-mhd-import-token`).
5. Quitar la marca `cancelacion_shopify`: ya es otro pedido de MHD.

### Automatización de pedidos (17-11-2026, implementada)

Decisiones de David del 17-11 sobre las del 31-10 (más abajo). Código en
`src/lib/mhd-order-auto.ts` (tareas), `mhd-order-auto-rules.ts` (reglas probadas en
`tests/mhd-order-auto.test.mjs`), `mhd-order-fulfill.ts` (envío, compartido con el botón),
`mhd-order-events.ts` (registro) y `mhd-order-report.ts` (resumen). Ruta
`/api/mhd-orders/tarea?tipo=…`, llamada por pg_cron con el token del importador.

| Tarea (pg_cron) | Cuándo | Qué hace |
|---|---|---|
| `sincro-vicente-pedidos-pedidos` | cada 5 min (cada 15 hasta el 18-11-2026) | Trae de Shopify los pagados sin enviar; si está encendido, exporta los listos; avisa de los pagados sin exportar |
| `sincro-vicente-pedidos-estados` | cada 10 min (:02, :12…; cada 30 hasta el 18-11-2026) | Lee en MHD todos los pedidos exportados: estados, facturas (a Shopify y correo), cancelaciones; si está encendido, marca los enviados |
| `sincro-vicente-pedidos-resumen` | cada hora | Solo sale a la hora elegida, una vez al día |

La tarea diaria de Garantía3 sigue leyendo pedidos y estados a las 9:00 UTC (lo necesita).

**Encendidos el 17-11-2026 (David):** marcar envíos y correo de factura a las 9:05 UTC
(EV61690 se marcó solo con TDN 30500000099 y aviso a la clienta) y la exportación
automática con corte 2026-11-17T09:05:50Z.

**Interruptores** (utils › Configuración › Pedidos MHD, `store_settings`):
- `pedidos_exportar_auto_activo` (apagado) y `pedidos_exportar_auto_desde` (corte, se pone
  al encender): solo pedidos «listos», creados después del corte, con
  `pedidos_exportar_margen_minutos` (30; a 0 desde el 18-11-2026, a petición: se exporta en la misma vuelta que se trae) desde el pago, como mucho 10 por pasada. Usa la
  misma exportación que el botón (relee Shopify y busca en MHD antes de enviar).
- `pedidos_envio_auto_activo` (apagado): marca en Shopify, avisando al cliente, los que
  MHD da por Enviado, En tránsito o Finalizado con **un** seguimiento. Sin seguimiento o
  con dos o más no marca nada y avisa (regla provisional del 31-10). Las recogidas en
  tienda no se tocan. Cada pedido se intenta una vez: un fallo avisa y se resuelve a mano.
  Si ya estaba marcado en el admin de Shopify, se anota sin avisar.
- `cancelar_en_shopify_activo` (encendido desde el 14-11) y `factura_correo_activo`
  (encendido desde el 3-12-2026; corte `factura_correo_desde` = 14-11-2026 para que EV61690 la reciba).
- `pedidos_aviso_sin_exportar_horas` (2): aviso de pagados sin exportar, listos y
  bloqueados con su motivo, de lunes a viernes de 9 a 20 h (Madrid). Una lista igual se
  repite como mucho una vez al día; una distinta avisa al momento.
- `pedidos_informe_hora` (9, Madrid) y `pedidos_informe_emails`: resumen diario.
- `pedidos_avisos_emails`: destinatarios de los avisos de pedidos.

**Avisos al momento** (`sendAlert`, a `pedidos_avisos_emails`): Shopify sin responder al
traer pedidos; exportación automática fallida (por pedido y motivo); envío sin marcar por
falta de seguimiento o por varios; envío fallido en Shopify; errores al leer estados
(MHD sin responder, factura o cancelación fallidas, correo de factura), en un aviso por
lista, como mucho uno al día si se repite igual; pagados sin exportar.

**Registro** (`mhd_sync_events`, sync `pedidos`): traídos, exportado, exportación fallida,
cambio de estado, enviado, envío fallido o a revisar, factura a Shopify, correos de
factura, cancelado en Shopify y errores. Lo apuntan las tareas y los botones.

**Resumen diario de pedidos:** últimas 24 h (traídos, exportados, cambios de estado,
enviados, facturas, cancelados, errores y avisos) y lo pendiente ahora (pagados sin
exportar, en MHD sin enviar, enviados sin marcar en Shopify, esperando factura).

**Pendiente (David, 17-11):** se sigue preguntando a MHD por **todos** los pedidos
exportados, sin exclusiones, hasta saber si MHD parte pedidos en varios envíos y
facturas. Propuesta para cuando se sepa: dejar de preguntar por los cancelados ya
tratados, por los enviados con factura ya entregada y por los de más de 60 días.

### Entregas y recogidas (20-11-2026)

Pedido por David el 20-11-2026. Detecta «entregado» en la página de seguimiento del
transportista y lo marca en Shopify, con aviso al cliente. Código en
`src/lib/mhd-order-delivery.ts` (tarea y Shopify) y `src/lib/mhd-order-tracking.ts`
(lectura de páginas y decisiones, con pruebas en `tests/mhd-order-tracking.test.mjs`).

- **Interruptor:** utils › Configuración › Pedidos MHD, «Entregas y recogidas»
  (`pedidos_entrega_auto_activo`), apagado al crearlo y **encendido por David el
  20-11-2026** (~14:50). Primera vuelta: EV61690 (TDN) marcado entregado con fecha
  19-11 10:41; EV99344, ya cerrado a mano, sin tocar. En el historial de EV61690 no
  consta correo «Entregado» al cliente, aunque las notificaciones «En reparto» y
  «Entregado» de Shopify están activadas (comprobado el 20-11-2026). Causa sin aclarar
  (quizá la fecha de ayer): mirarlo con el próximo pedido a domicilio.
- **Cuándo se mira:** tarea `sincro-vicente-pedidos-entregas`, cada hora a los :20; el
  código solo actúa de 8 a 21 (hora de Madrid). Solo pedidos exportados, sin cancelar,
  que MHD da por enviados **o que ya traen seguimiento aunque MHD siga en «Procesado»**
  (3-12-2026). A domicilio, **nunca antes de 24 h** desde el «Enviado» de MHD (la fecha
  de ese estado en su historial; sin «Enviado», la del último cambio); **en recogidas
  en tienda, sin espera**. A los **30 días** sin entregar (10 hasta el 16-12-2026) se deja de mirar y se avisa. Un
  pedido resuelto no se vuelve a mirar.
  _Aviso al dejar de mirar (7-12-2026, EV99360 y EV99361):_ decía «Lleva más de 10 días
  enviado por MHD y no consta entregado» aunque MHD seguía en «Procesado» y ON TIME ya
  daba EV99360 por entregado (el envío no estaba preparado en Shopify y no había dónde
  marcar la entrega), y aunque en EV99361 la página de SEUR no se podía leer. Ahora
  (`avisoCaducado`) lleva el número W de MHD y dice: si el transportista lo da por
  entregado (y que hay que preparar y marcar entregado en Shopify); si no, el estado de
  MHD («en «Procesado» desde…, no lo ha pasado a «Enviado»» o «lo dio por «Enviado» el…»),
  si en Shopify no está preparado (solo a domicilio), y el último estado del transportista
  o que no sabemos leer su página, con el número y el enlace. Los demás avisos de
  entrega llevan también el número W.
  _Motivo (3-12-2026, EV99375):_ recogida en Electrónica Vicente; MHD seguía en
  «Procesado» desde el 1-12 aunque ya daba el seguimiento de ON TIME, y ON TIME la
  entregó en la tienda de Burgos el 3-12 a las 13:11 («Entregada movil»). El proceso no
  la miró (solo miraba «Enviado») y, aun así, la espera de 24 h la habría retrasado. La
  API de ON TIME seguía en «En Reparto» (otra vez sin la entrega hecha desde el móvil).
  Se marcó a mano.
- **Recogida ya marcada a mano:** solo se marca «Listo para recoger» si el pedido de
  preparación sigue `OPEN`. Una vez listo (a mano o por el proceso) queda `IN_PROGRESS`
  en la tienda y sin acciones disponibles; entonces se apunta como resuelto («ya está
  listo para recoger en Shopify») sin repetir el traslado ni el correo al cliente.
  _Motivo (3-12-2026, EV99375):_ David lo marcó a mano antes que el proceso y la
  simulación iba a marcarlo otra vez porque contaba `IN_PROGRESS` como pendiente.
- **Un único seguimiento:** con varios (posible envío en partes) o sin enlace, no se
  hace nada y se avisa. El mismo número con y sin el cero delante (`030500000101` y
  `30500000101`, como lo da hoy MHD para TDN) cuenta como uno solo, y se usa siempre el
  número con el cero, sacándolo del enlace si hace falta (docs/API_MHD.md › Pendiente).
- **Lectura sin IA de los conocidos:** TDN (página en ISO-8859-1, línea «Entregado -
  037 CIUDAD - 19/11/2026 10:41») y ON TIME (Alertran: la primera visita redirige y da
  una cookie; tras «Tracking», fecha, hora, estado y delegación). La página se lee como
  un navegador sencillo, sin JavaScript (unos 200-350 ms).
- **API de ON TIME como segunda opinión (26-11-2026):** claves de David en
  `ONTIME_API_KEY`, `ONTIME_API_USER` y `ONTIME_API_PASSWORD` (`.env.local` y Vercel,
  producción). Se consulta `GET https://clientes.ontime.es/ords/core/v1/shipments/{número}/{cp}/tracking`
  (developer.ontime.es) con el `zip_code` que da MHD con el seguimiento (en la recogida,
  el de la tienda). Ve los envíos de la cuenta de MHD (`cliente=04148042`).
  Comparada con la página en los 6 pedidos ON TIME: las entregas de EV99345 y EV99344-2
  coinciden al minuto; en EV99354 iba por delante; pero en EV99352 no tenía la
  «Entregada movil» de la página 6 h después (se quedó en «En Reparto»). Por eso:
  **entregado si lo dice la página o la API; si no, manda la página; si la página no se
  entiende o no carga, la API en vez de la IA** (fuente `api`). Sus fechas son hora de
  Madrid aunque lleven «Z». «Caducado punto proximity» (CPCE) es el «En transito» de la
  página; sale «Incidencia» (INCI) en envíos sin incidencia en la página. Un fallo de la
  API no para nada; si no es 404, aviso (una vez al día). EV99350 da 404: su número
  `26157412` tampoco existe en la API.
- **CTT Express (27-11-2026):** la página del enlace de MHD
  (`cttexpress.com/localizador-de-envios/?sc=…`) llega sin el seguimiento (lo pinta con
  JavaScript), así que la IA solo veía menús y EV99353 no se marcó aunque estaba
  entregado el 25-11 a las 16:38. Se lee la consulta que hace la página por debajo,
  `https://wct.cttexpress.com/p_track_redis_v2.php?sc=<número largo del enlace>` (JSON,
  sin clave; el número corto de MHD no sirve), como «api». Códigos: 0000 pendiente,
  1000 enviado, 1500 en reparto, 2100 entregado. Si la consulta falla (no 404), aviso.
- **SEUR (27-11-2026), sin resolver:** misma situación (la página se monta con
  JavaScript; EV99351 entregado el 24-11 y EV99355 el 26-11, sin marcar). Su consulta
  (`POST https://www.seur.com/miseur/backend/consultarEnvioLTSimple`) está tras la
  protección contra robots de SEUR (Incapsula): una llamada respondió y la siguiente
  devolvió el reto. No se fuerza; los de SEUR se marcan a mano hasta tener un acceso
  oficial (API de SEUR con cuenta).
- **Transportista nuevo:** lo lee la IA (Haiku, esfuerzo bajo, respuesta con esquema:
  estado, fecha, `seguro`, resumen) **solo si el texto de la página ha cambiado** desde
  la última vez (`page_hash`). Se avisa a David para añadirle lectura fija. Si un
  conocido deja de entenderse (página cambiada), también pasa a la IA y se avisa.
  Solo se actúa si la IA dice entregado **y** seguro; si duda, aviso.
- **Incidencias** (ausente, devuelto, rechazado, no entregado…): aviso, sin marcar.
- **A domicilio:** evento «Entregado» (`fulfillmentEventCreate`, `DELIVERED`, con la
  fecha del transportista) en el envío ya marcado; Shopify avisa al cliente. Pide el
  permiso `write_fulfillments` (añadido por David el 20-11-2026). Si el envío aún no
  está marcado en Shopify, se espera; si ya figura entregado, no se toca.
- **Recogida en tienda:** el pedido de preparación sale asignado al Almacén MHD (de
  donde sale el stock). Como hace el botón «Transferir al lugar de retiro» (David con
  EV99344, 20-11-2026: transferencia → correo «listo para recoger» → recogido, y el stock
  de la tienda quedó en 0), primero se **transfiere a la tienda que eligió el cliente**
  (`fulfillmentOrderMove` a `destination.location`), **con sus unidades** (+ en la
  tienda y − en el almacén, `inventoryAdjustQuantities` con clave fija por pedido de
  preparación; sin tarjetas regalo ni servicios), y luego se marca **«Listo para
  recoger»** (`fulfillmentOrderLineItemsPreparedForPickup`), que manda el correo al
  cliente. **La recogida por el cliente se marca a mano** en la tienda.
- **Registro:** estado de cada seguimiento en `mhd_order_deliveries` (estado, texto,
  fecha, fuente lectura/IA, huella, veces mirado, llamadas a la IA, resultado). Lo hecho,
  en `mhd_sync_events` (`entregado`, `listo_recoger`, `entrega_revisar`) y en el resumen
  diario. Avisos a `pedidos_avisos_emails`, sin repetir.
- **En pantalla:** Pedidos MHD › «Ver historial» en cada pedido: la entrega según el
  transportista (último estado, fecha, si se leyó con IA, veces mirado, lo hecho en
  Shopify) y todos los apuntes del pedido en `mhd_sync_events` (desde el 17-11-2026),
  incluidos los errores que lo nombran (20-11-2026).
- **Resumen diario, «Pendiente ahora»:** las recogidas en tienda no cuentan como
  «sin marcar en Shopify»; van en dos líneas propias: listas para recoger (tienda y
  desde cuándo) y enviadas por MHD aún sin llegar (20-11-2026).
- **A mano:** `POST /api/mhd-orders/tarea?tipo=entregas&pedido=EV…` mira ese pedido
  aunque el interruptor esté apagado o sea fuera de horario; con `&simulacion=1` lee y
  dice qué haría, sin tocar Shopify ni la tabla.
- **Prueba:** EV99345 (recogida, ON TIME), 20-11-2026: «Entregada» a las 12:03 →
  transferido a Electrónica Vicente y «Listo para recoger»; Shopify mandó el correo a la
  clienta (14:45). El traslado por API solo movió lo comprometido y la tienda quedó en −1
  disponible (0 en existencia, 1 comprometido); por eso se mueven también las unidades.
  En EV99345 se corrigió con la misma operación: tienda 1 en existencia, 1 comprometido,
  0 disponible; almacén 58.

### Recogidas en utils (16-12-2026)

Pantalla **utils › Recogidas** (`/recogidas`, `src/lib/recogidas.ts`) para las tiendas
(misma cuenta que Facturas, `src/lib/acceso-tienda.ts`) y el equipo (menú «Tiendas»).

- **Lista:** los pedidos de Shopify con recogida (`delivery_method:pick-up`, los 100
  últimos), leídos en el momento. Por pedido: número, fecha, tienda, cliente (nombre,
  teléfono, email), artículos con su foto y enlace a la web, número W de MHD, fecha de envío de MHD, facturas de MHD (las del
  correo al cliente) y seguimiento, de `mhd_order_exports`. Filtros de tienda (se
  recuerda en el navegador) y de estado (por defecto, lo pendiente: sin recogidos),
  buscador y páginas de 10. Los cancelados no salen.
- **Estados:** En preparación (sin salir de MHD) → Enviado (MHD «Enviado» o con
  seguimiento) → En tienda («Listo para recoger» en Shopify; con la fecha desde la que
  espera y los días, sacada del `updatedAt` del pedido de preparación) → Recogido (recogida
  cerrada con envío). `src/lib/recogidas-estado.ts`, con pruebas.
- **«Ha llegado a la tienda»:** para cuando llega antes de que lo vea la tarea de
  entregas. Hace lo mismo que ella: traslado a la tienda con sus unidades y «Listo para
  recoger», con el aviso de Shopify al cliente (David: el aviso sale siempre).
- **«Recogido por el cliente»:** cierra la recogida en Shopify (`fulfillmentCreate`, sin
  correo). Si aún no estaba lista, antes hace lo anterior, aviso incluido.
- **Con la tarea de entregas:** antes de leer el seguimiento de una recogida, la tarea
  mira Shopify; si ya está lista o cerrada (por ella, a mano o desde aquí), la da por
  hecha y deja de vigilarla: sin error, sin otro correo y sin el aviso de los 10 días.
- **Sesión de tiendas (17-12-2026):** se renueva con el uso y caduca tras 12 h sin
  usarla. Facturas y Recogidas la comprueban al volver a la pestaña y cada 5 minutos
  (`/api/sesion`, que no renueva); si ha caducado, a la entrada, que devuelve a la misma
  pantalla. Las APIs sin sesión contestan 401 en JSON, nunca la página de entrada.
- **Registro:** `mhd_sync_events` (`listo_recoger` con `fuente: "tienda"` y `recogido`,
  con quién lo marcó), visibles en «Ver historial» de Pedidos MHD.

### Pendientes de utils › Pedidos MHD (15 y 16-12-2026)

Apuntados el 15-12 por error en `theme-enterprise-vicente/docs/PENDIENTES.md`; pasados aquí el 16-12. Para el 17-12.

- [ ] **Número W de MHD en cada pedido** (p. ej. EV99422 = `W261214065326`). Está en
  `mhd_order_exports.mhd_status_payload.pedido_en_shopify.numero` y en Shopify (`mhd.pedido_enlace`). Pregunta de David
  (16-12): **¿por qué solo sale en los pedidos nuevos?** Mirarlo antes de nada (el 15-12 los 85 pedidos de MHD tenían W
  en la base).
- [ ] **Buscador de texto en la lista**: número W, EV…, correo, nombre del cliente, teléfono, seguimiento, id de MHD.
  Decidir qué campos y si busca en lo cargado o en toda la base. Los pedidos antiguos de PrestaShop (`PS-4-…`) no están
  en sincro.
- [ ] **Estado «Pendiente de tracking»** en el filtro: MHD lo da por Enviado, En tránsito o Finalizado y no hay
  seguimiento, o está enviado en Shopify sin número. Recogidas fuera.
- [ ] **Repaso general de la pantalla** (se hizo con Codex): hacerlo junto con lo anterior, para no tocar dos veces
  `src/components/mhd-orders-page.tsx`.

Hecho el 16-12 de lo apuntado el 15-12: el envío automático ya no descarta «Enviado» sin número (reintenta y avisa a las
24 h) y la lectura de entregas mira hasta 30 días (antes 10). Además: formato nuevo del seguimiento de MHD, varios
seguimientos (se sigue el que ya lleva Shopify). SEUR: su consulta directa funciona desde una conexión normal, pero
bloquea Vercel, el VPS y Pladisel; David decide dejarlo así (los de SEUR quedan enviados, sin «entregado»).

Lección del 15-12 (EV99359): se marcó «Entregado» a mano sin prueba de entrega y Shopify mandó al cliente el correo de
«envío entregado». Antes de marcar «Entregado» a mano, comprobar la entrega y avisar de que sale ese correo. Se dejó
como está por decisión de David.

### Automatización de pedidos: decisiones (31-10-2026)

Al salir a producción, David exporta a mano para ver la salida y los errores. Los
procesos se preparan apagados, cada uno con su interruptor.

- **Botón de exportar:** hoy no existe en la pantalla. Uno por pedido exportable, con
  confirmación que muestre artículos, unidades, precio, portes, servicios y dirección.
- **Proceso 1, cada 5 min:** trae de Shopify los pedidos pagados y, al terminar,
  exporta los que estén listos, con la misma lógica que el botón.
- **Proceso 2, cada 10 min:** actualiza los estados de MHD y marca el envío y el
  seguimiento en Shopify, que avisa al cliente. La factura queda por decidir.
  _Con el seguimiento basta (9-12-2026, David):_ desde el 26-11 MHD dejaba los pedidos
  en «Procesado» aunque ya daba el seguimiento, e incluso entregados (último «Enviado»
  el 26-11). Ni se marcaba el envío en Shopify (esperaba «Enviado») ni se podía marcar
  la entrega (no había envío donde ponerla). Ahora se marca el envío con un único
  seguimiento aunque MHD siga en «Procesado»; sin seguimiento y sin «Enviado», se
  espera sin aviso; los cancelados, nunca (`decidirEnvio`). MHD dice estar arreglando
  el «Enviado»; cuando llegue, el pedido ya estará preparado y no cambia nada.
  _Arreglo a mano del 9-12-2026:_ 15 pedidos en «Procesado» con seguimiento y sin
  preparar. Los 8 entregados según el transportista (EV99356, EV99360, EV99361,
  EV99364, EV99365, EV99368, EV99371, EV99374) se prepararon sin aviso y se marcaron
  entregados con su fecha (no salió ningún correo, tampoco el de «entregado»); los 7
  en camino (EV99369, EV99370, EV99372, EV99373, EV99376, EV99377, EV99378), avisando
  al cliente. EV99361 (SEUR) se miró a mano en seur.com: entregado el 30-11 a las 14:05.
  EV99369 lleva 10 aparatos con un solo seguimiento y ON TIME dice «Entrega parcial»:
  se preparó entero (regla de envíos parciales) y queda por aclarar con MHD.
- **Avisos en tiempo real:** Shopify o MHD sin responder, fallo al exportar con la
  respuesta de MHD (uno por pedido), pedido bloqueado y fallo al marcar un envío.

**Envíos parciales, regla provisional hasta tener un ejemplo real de MHD:** Enviado con
un solo seguimiento se marca como envío completo, también con varios artículos. Con
dos o más seguimientos no se marca nada y se avisa. Ojo: David espera que MHD detalle
productos y seguimiento de cada envío, y [API_MHD.md](API_MHD.md) recoge lo contrario.

**Servicios en el envío:** cada producto que MHD dé por enviado arrastra sus servicios
asociados, que también se marcan como enviados. El envío completo ya cierra las líneas
sin envío; con envíos por artículo habrá que incluirlas por `lineItemGroup`. Sin probar
con un pedido real: si Shopify acepta mezclar líneas con y sin envío en una operación.
_Un solo correo (9-12-2026):_ EV99350 (24-11) recibió dos correos de envío, uno por la
retirada del aparato usado (ubicación «Electrónica Vicente») y otro por el televisor
(«Almacén MHD»). Ahora solo avisa la parte que lleva el aparato (`SHIPPING`); los
servicios se preparan sin aviso (`fulfillShopifyOrder`).
Falta confirmar si las garantías siguen la misma regla.

### Fallos en la vuelta de sincronización (31-10-2026, sin implementar)

Propuesto y sin objeción de David: si falla un paso, los demás siguen y la vuelta queda
como fallida, con un correo por hora por paso mientras dure el fallo. Las garantías se
marcan enviadas con su aparato, como los servicios.

### Exportar con datos viejos (pendiente del cliente, 31-10-2026)

**Trasladado al cliente, a la espera de respuesta.** Hoy la exportación se fía de la
copia guardada: un pedido reembolsado o cancelado después sigue como exportable y se
usa `quantity`, no `currentQuantity`.

Propuesta: releer el pedido en Shopify justo antes de exportar, con el botón y en
automático. Si ya no está pagado, está cancelado o está enviado, se bloquea y se avisa;
cantidades y dirección, las actuales. La sincronización refrescaría además los pedidos
guardados sin exportar.

Preguntas al cliente: qué hacer con un reembolso parcial (propuesta: bloquear y
revisar), si se editan pedidos en Shopify o se cancelan y rehacen, y si un cambio de
dirección tras el pago se hace en Shopify.

### Duplicados en MHD: decisiones (31-10-2026)

Buscar en MHD por `referencia_web` antes de cada envío y tras cualquier fallo. La
búsqueda es exacta y hay que pasar el `#`: el 31-10 `#1003` devolvió su pedido, y
`1003` y `#1009`, ninguno. Si existe completo, se recuperan sus datos sin reenviar; si
existe incompleto, a revisión manual con aviso; si la búsqueda falla, no se envía nada.
Sin reintentos automáticos: el proceso 1 intenta una vez y avisa. Un botón «Comprobar
en MHD» resuelve los pedidos con resultado desconocido.

### Exportación manual (31-10-2026)

Pedidos MHD muestra «Exportar a MHD» en los pedidos exportables, con una confirmación
de lo que se va a enviar. La lógica está en `src/lib/mhd-order-export.ts`, sin depender
de la sesión, para que la use también el proceso automático.

- Antes de enviar se relee el pedido en Shopify: si está cancelado, ya no figura como
  pagado o cambió desde la última lectura, no se envía. Si Shopify o MHD no responden,
  tampoco.
- La búsqueda por referencia no trae artículos: se compara con `GET /orders/:id`. Un
  pedido cancelado en MHD (estado 13) no impide exportar; solo se avisa.
- Solo un rechazo 4xx sin pedido creado permite reintentar. Un 5xx, un corte o una
  respuesta incompleta quedan como resultado desconocido y se busca en MHD al momento.
- «Comprobar en MHD» nunca envía: si encuentra el pedido, recupera sus datos; si no
  existe, el pedido vuelve a poder exportarse; si no coincide, se revisa a mano.
