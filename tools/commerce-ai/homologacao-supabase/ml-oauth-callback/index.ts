// NOX homologação: endpoint reservado, bloqueado por construção.
// Não acessa variáveis de segredo, query string, banco ou rede externa.
Deno.serve((_req: Request) => new Response(JSON.stringify({
  ambiente: "homologacao",
  estado: "aguardando_configuracao_segura",
  autorizacao_habilitada: false
}), {
  status: 423,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff"
  }
}));
