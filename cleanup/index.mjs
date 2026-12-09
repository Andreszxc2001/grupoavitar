export default {
  async scheduled() {
    console.log("Limpieza desactivada: las reglas solo filtran las vacantes mostradas.");
  },
  async fetch() {
    return new Response("No encontrado", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "strict-origin-when-cross-origin",
      },
    });
  },
};
