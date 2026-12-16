<?php
// Proxy de la consulta de seguimiento de SEUR, para la lectura de entregas de sincro-vicente (16-12-2026).
// SEUR (Incapsula) bloquea las llamadas que salen de servidores (Vercel, VPS): devuelve 200 con su página de
// bloqueo en vez del JSON. Pasando por aquí, salen con la IP de este servidor, como MHD, Icecat y Garantía3.
//
// Publicar en pladisel.es/utils/proxy-seur/proxy-seur.php (con el token real; el de aquí es de muestra).
// Compatible con PHP 7.0. Solo hace una cosa, para que no sirva de proxy abierto:
// - ?numero=<número de SEUR tal como lo da MHD, EXPMY… o solo cifras> consulta
//   https://www.seur.com/miseur/backend/consultarEnvioLTSimple y devuelve su respuesta tal cual.
// - ?ip=1 devuelve la IP de salida de este servidor.
// El token llega en la cabecera X-Proxy-Token o en ?token=.

const PROXY_TOKEN = 'CAMBIAR-POR-EL-TOKEN-REAL';
const SEUR_URL = 'https://www.seur.com/miseur/backend/consultarEnvioLTSimple';
const BROWSER_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

header('Content-Type: application/json; charset=utf-8');

$token = isset($_SERVER['HTTP_X_PROXY_TOKEN']) ? $_SERVER['HTTP_X_PROXY_TOKEN'] : (isset($_GET['token']) ? $_GET['token'] : '');
if (PROXY_TOKEN === '' || strpos(PROXY_TOKEN, 'CAMBIAR') === 0 || !hash_equals(PROXY_TOKEN, (string) $token)) {
    http_response_code(401);
    echo json_encode(['error' => 'No autorizado']);
    exit;
}

function llamar($url, $body, &$status) {
    $curl = curl_init($url);
    $headers = ['Accept: application/json', 'User-Agent: ' . BROWSER_USER_AGENT];
    if ($body !== null) {
        $headers[] = 'Content-Type: application/json';
        $headers[] = 'Origin: https://www.seur.com';
        $headers[] = 'Referer: https://www.seur.com/miseur/mis-envios';
    }
    curl_setopt_array($curl, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 30,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_FOLLOWLOCATION => false,
    ]);
    if ($body !== null) {
        curl_setopt($curl, CURLOPT_POST, true);
        curl_setopt($curl, CURLOPT_POSTFIELDS, $body);
    }
    $respuesta = curl_exec($curl);
    if ($respuesta === false) {
        $status = 502;
        return json_encode(['error' => 'Proxy: ' . curl_error($curl)]);
    }
    $status = curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
    return $respuesta;
}

if (isset($_GET['ip'])) {
    $ip = llamar('https://api.ipify.org', null, $status);
    echo json_encode(['ip' => trim($ip)]);
    exit;
}

$numero = isset($_GET['numero']) ? trim((string) $_GET['numero']) : '';
if (!preg_match('/^[A-Za-z0-9]{6,40}$/', $numero)) {
    http_response_code(400);
    echo json_encode(['error' => 'Falta ?numero= (solo letras y cifras)']);
    exit;
}

$body = json_encode([
    'telefono' => null, 'email' => null, 'identificador_busqueda' => $numero, 'idioma' => 'es', 'cod_postal' => '',
    'tipo_actor' => 'DST', 'cipher' => false, 'origen_mkt' => false,
]);
$respuesta = llamar(SEUR_URL, $body, $status);
http_response_code($status);
echo $respuesta;
