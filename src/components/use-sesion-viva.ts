"use client";

import { useEffect } from "react";

// Al volver a la pestaña (y cada 5 minutos con ella a la vista) se pregunta si la sesión sigue viva; si ha caducado,
// a la entrada, que luego devuelve a esta misma pantalla (David, 17-12-2026). Un fallo de red no saca a nadie.
export function useSesionViva(pantalla: "/facturas" | "/recogidas") {
  useEffect(() => {
    let saliendo = false;
    async function comprobar() {
      if (saliendo || document.visibilityState !== "visible") return;
      const response = await fetch("/api/sesion", { cache: "no-store" }).catch(() => null);
      if (response?.status === 401) { saliendo = true; window.location.assign(`/login?next=${encodeURIComponent(pantalla)}`); }
    }
    const alVolver = () => void comprobar();
    document.addEventListener("visibilitychange", alVolver);
    window.addEventListener("focus", alVolver);
    const reloj = window.setInterval(alVolver, 5 * 60_000);
    return () => { document.removeEventListener("visibilitychange", alVolver); window.removeEventListener("focus", alVolver); window.clearInterval(reloj); };
  }, [pantalla]);
}
