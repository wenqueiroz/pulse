// Inteligência do Pulse: chama o Claude pelo AI Gateway do Netlify (sem chave da Anthropic).
// Só responde para quem está logado no Supabase do app e respeita um limite mensal.
import Anthropic from '@anthropic-ai/sdk';

const SB_URL = 'https://qosveqvjgtxpfiwfjame.supabase.co';
const SB_KEY = 'sb_publishable_gva0VmeLmvok5n7Qc86Bag_GhAmhFtU';
const MODEL_FAST = process.env.PULSE_MODEL_FAST || 'claude-haiku-5-5';
const MODEL_SMART = process.env.PULSE_MODEL_SMART || 'claude-sonnet-5-5';
const CAP = Number(process.env.PULSE_AI_MONTHLY_UNITS || 200); // conversa = 1, gerar/revisar/PDF = 10

const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });

async function who(token) {
  const r = await fetch(SB_URL + '/auth/v1/user', { headers: { apikey: SB_KEY, Authorization: 'Bearer ' + token } });
  if (!r.ok) return null;
  const u = await r.json();
  return u && u.id ? u : null;
}
async function useBudget(token, uid, units) {
  const month = new Date().toISOString().slice(0, 7);
  const h = { apikey: SB_KEY, Authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  let used = 0;
  try {
    const r = await fetch(SB_URL + '/rest/v1/docs?select=data&user_id=eq.' + uid + '&id=eq.ai-usage', { headers: h });
    const rows = r.ok ? await r.json() : [];
    const d = rows[0] && rows[0].data;
    if (d && d.month === month) used = Number(d.units) || 0;
  } catch (e) {}
  if (used + units > CAP) return { ok: false, used };
  try {
    await fetch(SB_URL + '/rest/v1/docs?on_conflict=user_id,id', {
      method: 'POST', headers: { ...h, Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ user_id: uid, id: 'ai-usage', data: { kind: 'usage', month, units: used + units }, updated_at: new Date().toISOString() })
    });
  } catch (e) {}
  return { ok: true, used: used + units };
}

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405);
  if (!process.env.ANTHROPIC_BASE_URL && !process.env.ANTHROPIC_API_KEY)
    return json({ error: 'A inteligência do Netlify ainda não foi ativada neste projeto. Publique uma versão em produção e tente de novo.' }, 503);
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const user = token ? await who(token) : null;
  if (!user) return json({ error: 'Entre na sua conta do Pulse para usar o treinador.' }, 401);

  let body;
  try { body = await req.json(); } catch (e) { return json({ error: 'Pedido inválido.' }, 400); }
  const smart = body.tier === 'complex';
  const budget = await useBudget(token, user.id, smart ? 10 : 1);
  if (!budget.ok) return json({ error: 'O limite de inteligência deste mês acabou. Ele volta no dia 1º.' }, 429);

  let messages = Array.isArray(body.messages) ? body.messages.slice(-30) : [];
  messages = messages.filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map(m => ({ role: m.role, content: m.content.slice(0, 60000) }));
  if (!messages.length || messages[0].role !== 'user') return json({ error: 'Mensagem vazia.' }, 400);
  const imgs = Array.isArray(body.images) ? body.images.slice(0, 4) : [];
  if (imgs.length) {
    const last = messages[messages.length - 1];
    last.content = [...imgs.filter(i => i && i.data).map(i => ({ type: 'image', source: { type: 'base64', media_type: i.type || 'image/jpeg', data: i.data } })), { type: 'text', text: last.content }];
  }
  const system = 'Você é a inteligência do app de treino Pulse. Responda em português do Brasil.' +
    (body.json ? ' Responda somente com JSON válido, sem texto antes ou depois e sem blocos de código.' : '');

  const client = new Anthropic();
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(ctrl) {
      try {
        const s = client.messages.stream({ model: smart ? MODEL_SMART : MODEL_FAST, max_tokens: smart ? 8000 : 1500, system, messages });
        s.on('text', t => ctrl.enqueue(enc.encode(t)));
        await s.finalMessage();
      } catch (e) {
        ctrl.enqueue(enc.encode('\n[[erro]] ' + String((e && e.message) || e).slice(0, 300)));
      }
      ctrl.close();
    }
  });
  return new Response(stream, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-pulse-units': String(budget.used) } });
};

export const config = { path: '/api/ai' };
