<?php
declare(strict_types=1);

/*
 * Búsqueda de facturas de Electrónica Vicente para el personal de tienda (utils.electronicavicente.com › Facturas).
 * Va en pladisel.es/utils/proxy-facturas/, al lado de proxy-facturas.php, y usa su mismo config.php (la IP de
 * pladisel.es es la autorizada en SQL Server). PHP 7.0: sin funciones flecha ni tipos que acepten null.
 *
 * A diferencia de proxy-facturas.php (clientes: solo lo de su email o su pedido), aquí se busca por pedido, factura,
 * DNI, nombre o teléfono y salen facturas de cualquier cliente. Por eso tiene su propio token, que solo conoce el
 * servidor de utils, y lee otra vista: ELECTRONICA_VICENTE_B2C_Facturas_Busqueda (todas las series, con dni, nombre y
 * teléfono). La vista original y el proxy de clientes no se tocan.
 *
 * Solo consultas fijas y con parámetros. Nunca devuelve ruta_pdf ni el email, y si el PDF falla no dice su dirección.
 *
 * POST JSON con «Authorization: Bearer <FACTURAS_TIENDA_TOKEN>»:
 *   {"action":"health"}
 *   {"action":"buscar", "campo":"pedido|factura|dni|nombre|telefono", "valor":"…"}
 *   {"action":"pdf", "factura":"FW26V002955"}          el PDF (application/pdf)
 *
 * config.php necesita, además de SQL_* y lo del proxy de clientes:
 *   define("FACTURAS_TIENDA_TOKEN", "…");                                  // propio, 64 hex (openssl rand -hex 32)
 *   define("FACTURAS_VISTA_BUSQUEDA", "ELECTRONICA_VICENTE_B2C_Facturas_Busqueda"); // opcional, es el valor por defecto
 */

require_once __DIR__ . "/config.php";

const MAX_RESULTADOS = 200;
const MAX_PDF_BYTES = 15 * 1024 * 1024;
// FW26V002955, BW26V…, VFP… y VBP…: letras de serie y luego letras, cifras o guiones (va en el nombre del PDF).
const PATRON_FACTURA = '/^[A-Z]{2,4}[A-Z0-9\-]{4,20}$/';

function longitud(string $texto): int {
    return (int) preg_match_all('/./us', $texto);
}

function respond(int $status, array $body) {
    http_response_code($status);
    header("Content-Type: application/json; charset=utf-8");
    header("Cache-Control: no-store");
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_PARTIAL_OUTPUT_ON_ERROR);
    exit;
}

function connect() {
    $conn = sqlsrv_connect(SQL_HOST, [
        "Database" => SQL_DATABASE,
        "UID" => SQL_USERNAME,
        "PWD" => SQL_PASSWORD,
        "CharacterSet" => "UTF-8",
        "ReturnDatesAsStrings" => true,
    ]);
    if ($conn === false) {
        error_log("Busqueda facturas: error de conexion.");
        respond(503, ["error" => "No se pudo conectar con SQL Server."]);
    }
    return $conn;
}

function fetch_all($conn, string $sql, array $params): array {
    $stmt = sqlsrv_query($conn, $sql, $params, ["QueryTimeout" => 25]);
    if ($stmt === false) {
        // Solo el SQLSTATE y el número de SQL Server (p. ej. 208 = la vista no existe, 229 = sin permiso), sin el texto.
        $codigos = array_map(function ($e) { return $e["SQLSTATE"] . "/" . $e["code"]; }, sqlsrv_errors() ?: []);
        error_log("Busqueda facturas: error en la consulta " . implode(", ", $codigos));
        respond(500, ["error" => "No se pudo ejecutar la consulta.", "codigos" => $codigos]);
    }
    $rows = [];
    while ($row = sqlsrv_fetch_array($stmt, SQLSRV_FETCH_ASSOC)) {
        $rows[] = $row;
    }
    sqlsrv_free_stmt($stmt);
    return $rows;
}

function vista(): string {
    $vista = defined("FACTURAS_VISTA_BUSQUEDA") ? FACTURAS_VISTA_BUSQUEDA : "ELECTRONICA_VICENTE_B2C_Facturas_Busqueda";
    if (!preg_match('/^[A-Za-z0-9_]+$/', $vista)) respond(500, ["error" => "Vista mal configurada."]);
    return "[dbo].[$vista]";
}

function like_contiene(string $texto): string {
    return "%" . str_replace(["[", "%", "_"], ["[[]", "[%]", "[_]"], $texto) . "%";
}

// Expresión SQL que deja una columna solo con letras y cifras de un DNI o un teléfono (sin espacios, puntos, guiones,
// barras, paréntesis ni «+»). SQL Server 2017 no tiene expresiones regulares.
function sql_limpio(string $columna): string {
    $sql = "UPPER(ISNULL($columna, ''))";
    foreach ([" ", ".", "-", "/", "(", ")", "+"] as $c) $sql = "REPLACE($sql, '$c', '')";
    return $sql;
}

// Los anticipos (VFP…) y sus abonos (VBP…) no salen en la búsqueda (David, 2026-12-02); utils también los filtra.
// FW… factura web, BW… abono web, VFP… anticipo (prepago de tienda), VBP… su abono, que lo compensa.
function tipo(string $factura, $importe): string {
    if (strpos($factura, "VFP") === 0) return "anticipo";
    if (strpos($factura, "VBP") === 0) return "abono de anticipo";
    if (strpos($factura, "BW") === 0) return "abono";
    if (strpos($factura, "FW") === 0) return "factura";
    return (is_numeric($importe) && (float) $importe < 0) ? "abono" : "factura";
}

// --- Entrada ---------------------------------------------------------------

if ($_SERVER["REQUEST_METHOD"] !== "POST") respond(405, ["error" => "Sólo se admite POST."]);

if (!defined("FACTURAS_TIENDA_TOKEN") || strlen(FACTURAS_TIENDA_TOKEN) < 32) respond(500, ["error" => "Falta el token en config.php."]);
$authorization = $_SERVER["HTTP_AUTHORIZATION"] ?? "";
if (!preg_match('/^Bearer\s+(.+)$/i', $authorization, $m) || !hash_equals(FACTURAS_TIENDA_TOKEN, trim($m[1]))) {
    respond(401, ["error" => "No autorizado."]);
}

$body = json_decode((string) file_get_contents("php://input"), true);
if (!is_array($body)) respond(400, ["error" => "El cuerpo debe ser JSON válido."]);
$action = (string) ($body["action"] ?? "");

// --- Acciones ----------------------------------------------------------------

if ($action === "health") {
    $conn = connect();
    fetch_all($conn, "SELECT TOP 1 1 AS ok FROM " . vista(), []);
    sqlsrv_close($conn);
    respond(200, ["ok" => true, "checkedAt" => gmdate("c")]);
}

if ($action === "buscar") {
    $campo = (string) ($body["campo"] ?? "");
    $valor = trim((string) preg_replace('/\s+/u', " ", (string) ($body["valor"] ?? "")));
    if ($valor === "" || longitud($valor) > 80) respond(422, ["error" => "Escribe qué buscar."]);

    $where = "";
    $params = [];
    if ($campo === "pedido") {
        // Los clientes lo conocen como «4-5108084», «5108084» o, en Shopify, «PS-4-5108084».
        $pedido = strtoupper(preg_replace('/\s+/', "", $valor));
        if (!preg_match('/^[A-Z0-9#\-_\/]{3,40}$/', $pedido)) respond(422, ["error" => "Número de pedido no válido."]);
        if (strpos($pedido, "PS-") === 0) $pedido = substr($pedido, 3);
        $opciones = [$pedido];
        if (preg_match('/^[0-9]{7}$/', $pedido)) $opciones[] = "4-" . $pedido;
        $marcas = implode(", ", array_fill(0, count($opciones), "?"));
        $where = "num_pedido IN ($marcas) OR ref_cliente IN ($marcas)";
        $params = array_merge($opciones, $opciones);
    } elseif ($campo === "factura") {
        $factura = strtoupper(preg_replace('/\s+/', "", $valor));
        if (!preg_match(PATRON_FACTURA, $factura)) respond(422, ["error" => "Número de factura no válido."]);
        $where = "num_factura = ?";
        $params = [$factura];
    } elseif ($campo === "dni") {
        $dni = strtoupper(preg_replace('/[^A-Za-z0-9]/', "", $valor));
        if (strlen($dni) < 5 || strlen($dni) > 20) respond(422, ["error" => "DNI o NIF no válido."]);
        if (strpos($dni, "ES") === 0 && strlen($dni) > 9) $dni = substr($dni, 2);
        $where = sql_limpio("dni") . " IN (?, ?)";
        $params = [$dni, "ES" . $dni];
    } elseif ($campo === "telefono") {
        // Se comparan las 9 últimas cifras: da igual que esté guardado con espacios, guiones o con +34 / 0034 delante.
        $cifras = preg_replace('/[^0-9]/', "", $valor);
        if (strlen($cifras) < 9 || strlen($cifras) > 15) respond(422, ["error" => "Escribe el teléfono completo (al menos 9 cifras)."]);
        $where = "RIGHT(" . sql_limpio("telefono") . ", 9) = ?";
        $params = [substr($cifras, -9)];
    } elseif ($campo === "nombre") {
        // Cada palabra tiene que aparecer en el nombre, en cualquier orden («david conde» encuentra «CONDE LAZARO, DAVID»).
        $palabras = array_values(array_filter(explode(" ", $valor), function ($p) { return $p !== ""; }));
        if (longitud(str_replace(" ", "", $valor)) < 3) respond(422, ["error" => "Escribe al menos 3 letras del nombre."]);
        if (count($palabras) > 6) respond(422, ["error" => "Demasiadas palabras: usa como mucho 6."]);
        $partes = [];
        foreach ($palabras as $p) { $partes[] = "nombre LIKE ?"; $params[] = like_contiene($p); }
        $where = implode(" AND ", $partes);
    } else {
        respond(422, ["error" => "Campo de búsqueda no válido."]);
    }

    $conn = connect();
    $rows = fetch_all($conn,
        "SELECT DISTINCT TOP " . (MAX_RESULTADOS + 1) . " num_factura, fecha, importe_total, num_pedido, ref_cliente, cod_cliente,"
            . " LTRIM(RTRIM(dni)) AS dni, LTRIM(RTRIM(nombre)) AS nombre, LTRIM(RTRIM(telefono)) AS telefono"
            . " FROM " . vista() . " WHERE ($where) AND num_factura NOT LIKE 'VFP%' AND num_factura NOT LIKE 'VBP%'"
            . " ORDER BY fecha DESC, num_factura DESC",
        $params);
    sqlsrv_close($conn);

    $hayMas = count($rows) > MAX_RESULTADOS;
    $facturas = array_map(function ($r) {
        $r["tipo"] = tipo((string) $r["num_factura"], $r["importe_total"]);
        return $r;
    }, array_slice($rows, 0, MAX_RESULTADOS));
    respond(200, ["count" => count($facturas), "hayMas" => $hayMas, "facturas" => $facturas]);
}

if ($action === "pdf") {
    $factura = strtoupper(trim((string) ($body["factura"] ?? "")));
    if (!preg_match(PATRON_FACTURA, $factura)) respond(422, ["error" => "Número de factura no válido."]);

    $conn = connect();
    $rows = fetch_all($conn, "SELECT TOP 1 ruta_pdf FROM " . vista() . " WHERE num_factura = ? AND ruta_pdf IS NOT NULL AND ruta_pdf <> ''", [$factura]);
    sqlsrv_close($conn);
    if (!$rows) respond(404, ["error" => "Factura no encontrada."]);

    // La vista guarda el servidor antiguo (gestiona-te.com); los PDF están en vpn.sib.es. Mismo cambio que el proxy de
    // clientes (FACTURAS_PDF_DE / FACTURAS_PDF_A en config.php). Solo se leen direcciones http(s) de ese servidor.
    $de = defined("FACTURAS_PDF_DE") ? FACTURAS_PDF_DE : "://gestiona-te.com:";
    $a = defined("FACTURAS_PDF_A") ? FACTURAS_PDF_A : "://vpn.sib.es:";
    $ruta = str_replace($de, $a, (string) $rows[0]["ruta_pdf"]);
    $u = parse_url($ruta);
    $hostPermitido = parse_url("http" . rtrim($a, ":"), PHP_URL_HOST);
    if (!$u || !in_array($u["scheme"] ?? "", ["http", "https"], true) || ($u["host"] ?? "") !== $hostPermitido) {
        error_log("Busqueda facturas: ruta de PDF inesperada para $factura.");
        respond(404, ["error" => "Esta factura no tiene PDF en el servidor de facturas."]);
    }

    // Ojo: pladisel.es va detrás de Cloudflare, que cambia las respuestas 502 y 504 por su propia página; por eso los
    // fallos van como 404 (no hay PDF) o 503 (no se pudo leer), que sí llegan con su mensaje.
    $ctx = stream_context_create(["http" => ["timeout" => 20, "ignore_errors" => true], "ssl" => ["verify_peer" => false, "verify_peer_name" => false]]);
    $pdf = @file_get_contents($ruta, false, $ctx, 0, MAX_PDF_BYTES + 1);
    $estado = 0;
    if (isset($http_response_header[0]) && preg_match('/^HTTP\/\S+\s+(\d{3})/', $http_response_header[0], $mm)) $estado = (int) $mm[1];
    if ($estado === 404) {
        error_log("Busqueda facturas: el servidor de PDF no tiene $factura.");
        respond(404, ["error" => "Esta factura no tiene PDF en el servidor de facturas.", "estado_origen" => 404]);
    }
    if ($pdf === false || $pdf === "" || $estado !== 200) {
        error_log("Busqueda facturas: no se pudo leer el PDF de $factura (HTTP $estado).");
        respond(503, ["error" => "No se pudo leer el PDF.", "estado_origen" => $estado]);
    }
    if (strlen($pdf) > MAX_PDF_BYTES || substr($pdf, 0, 4) !== "%PDF") {
        error_log("Busqueda facturas: el PDF de $factura no es valido.");
        respond(503, ["error" => "El PDF no es válido.", "estado_origen" => $estado]);
    }

    http_response_code(200);
    header("Content-Type: application/pdf");
    header("Content-Disposition: attachment; filename=\"$factura.pdf\"");
    header("Cache-Control: no-store");
    header("Content-Length: " . strlen($pdf));
    echo $pdf;
    exit;
}

respond(400, ["error" => "Acción no reconocida."]);
