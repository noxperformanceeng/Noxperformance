// ERP NOX · chaves do Supabase para as funções do servidor.
// Usa as chaves novas (secreta "servidor" e publicável "default"); enquanto não existirem, cai nas antigas (legadas).
const ler = (variavel: string, nome: string): string | undefined => {
  try { return JSON.parse(Deno.env.get(variavel) ?? '{}')?.[nome] || undefined; } catch { return undefined; }
};
export const chaveServidor = (): string => ler('SUPABASE_SECRET_KEYS', 'servidor') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
export const chavePublica = (): string => ler('SUPABASE_PUBLISHABLE_KEYS', 'default') ?? Deno.env.get('SUPABASE_ANON_KEY')!;
// cabeçalhos para chamar a API direto (sem supabase-js): chave nova vai só no apikey
export const cabecalhosServidor = (): Record<string, string> => {
  const c = chaveServidor();
  return c.startsWith('sb_') ? { apikey: c } : { apikey: c, Authorization: `Bearer ${c}` };
};
