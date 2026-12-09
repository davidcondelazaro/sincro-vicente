import { workerClient } from "@/lib/mhd-importer/jobs";
import { shopifyConfigFromEnv } from "@/lib/mhd-importer/store-filters";
import { runTurn, startRun } from "@/lib/collection-order/runner";

// Ordenación de colecciones (src/lib/collection-order). La llama pg_cron con la clave de las sincronizaciones
// (`x-mhd-import-token`): cada minuto, para trabajar la pasada en marcha (si no hay, no hace nada), y a las 2:00 y
// 3:00 UTC con `?programada=1`, que crea la pasada de la noche solo en la llamada que cae a las 4 de Madrid.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const madridHour = () => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Madrid", hour: "2-digit", hourCycle: "h23" }).format(new Date()));

export async function POST(request: Request) {
  const db = workerClient(process.env);
  const token = request.headers.get("x-mhd-import-token");
  const { data: valid } = token ? await db.rpc("mhd_import_token_valid", { p_token: token }) : { data: false };
  if (valid !== true) return Response.json({ error: "No autorizado" }, { status: 401 });
  const params = new URL(request.url).searchParams;
  try {
    if (params.get("programada") === "1") {
      if (madridHour() !== 4) return Response.json({ ok: true, skipped: "No son las 4 en Madrid" });
      return Response.json(await startRun(db, { origin: "programada" }));
    }
    return Response.json(await runTurn({ db, shopify: shopifyConfigFromEnv(process.env) }));
  } catch (caught) {
    return Response.json({ ok: false, error: caught instanceof Error ? caught.message : String(caught) }, { status: 500 });
  }
}
