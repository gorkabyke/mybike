# MyBike

Entrenador personal de ciclismo para iPhone: plan adaptativo y rutas por sesión.

Fase 1: app instalable, onboarding de 9 pasos, perfil con zonas, edición por secciones, historial y copia de seguridad.
Fase 2a: biblioteca de 19 sesiones, plan por bloques, pantallas Hoy y Plan, detalle de sesión.
Fase 2b: mover sesiones, calendario mensual y exportación .FIT / .ZWO.
Plan flexible: disponibilidad por día, chat para ajustar semanas y reequilibrio de carga.
Fase 3a: registro de entrenos (.FIT, .GPX, manual), cumplimiento, forma/fatiga/frescura, curva de potencia.
Fase 3b: conexión con Strava (claves solo en el dispositivo) y sincronización automática.
Fase 4a: mapa (MapLibre + OpenFreeMap), rutas circulares por sesión con BRouter, perfil y GPX.
Fase 4b: detección de puertos, rutas alrededor de un puerto o de un llano según la sesión y rutas favoritas.
Rutas 4b+: planificador nuevo (evita ciudades y tráfico, usa tus salidas de Strava, OpenRouteService opcional con BRouter de respaldo).
Fase 5: adaptación del plan (sesión fallada recolocada, recuperación por frescura baja o fatiga, chequeo diario, subida de carga y nuevo FTP propuestos, previsión de forma para el evento, historial con deshacer).
Fase 6: entrenador con IA (Gemini, clave solo en el móvil): chat con tus datos, cambios del plan en lenguaje natural con deshacer y resumen semanal.
Prueba completa (v23): rutas sin recorridos rotos ni de más ciudad de la necesaria (máx. 3), fondos con tempo en llano, IA más rápida (Gemini 3.x pensando poco), chequeo diario en la copia y nombres de Strava con símbolos.
Rutas (v24): mancha urbana real de cualquier ciudad por densidad de calles (OpenFreeMap), llanos más cortos si hace falta y, si no hay ruta perfecta, las que menos ciudad tienen avisando de los km urbanos.
Rutas (v25): los pueblos y ciudades pequeñas (mancha de menos de 8 km²) no cuentan como ciudad, menos tráfico permitido con aviso de km con tráfico, km de sobra acotados (máx. 1,5×) y, si la salida cae donde no hay calles para bici, se mueve a la más cercana.
Rutas (v26): cada entreno pide su ruta (km por duración y ritmo ±20 %, desnivel máximo por tipo); la sesión se coloca sobre la ruta (calentamiento, aproximación, series numeradas, recuperaciones, vuelta a la calma) y se eligen las rutas en las que las series caen en buen terreno; mapa y perfil coloreados por zona con leyenda, tabla por km con potencia, puntos de las series en el GPX, y botón para probar con más km cuando desde la salida no encaja.

## Pruebas

Antes de cada publicación: `npm install` (una vez) y `npm test`. Hay pruebas de la lógica (`tests/unit.test.mjs`) y un recorrido completo de la app en Chromium con Strava, Gemini y los servicios de rutas simulados (`tests/e2e.cjs`, `VERBOSE=1` para ver cada pantalla). GitHub las pasa solas en cada push (pestaña Actions).
