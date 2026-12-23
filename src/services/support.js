import { delayReason } from '../utils/logic.js';

const text = (o, eta) => `Order ${o._id} is ${o.status}. ` +
  (eta != null ? `Estimated arrival in ${eta} minutes. ` : '') +
  `Delay check: ${delayReason(o).replaceAll('_', ' ').toLowerCase()}.`;

// The model must call the tool; its reply is rejected if it names any other status
export async function answer(question, lookup) {
  const { order, eta } = await lookup();
  const fallback = { answer: text(order, eta), status: order.status, reason: delayReason(order), source: 'template' };
  const key = process.env.GROQ_API_KEY;
  if (!key) return fallback;
  const tools = [{ type: 'function', function: { name: 'get_order', description: 'Real status, ETA and delay reason of this order',
    parameters: { type: 'object', properties: {} } } }];
  const messages = [{ role: 'system', content: 'Answer order support questions using only the tool result. Never invent a status, time or cause. Reply in two sentences.' },
    { role: 'user', content: question }];
  const call = async tool_choice => {
    const r = await fetch(process.env.GROQ_URL || 'https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: process.env.AI_MODEL || 'openai/gpt-oss-20b', messages, tools, tool_choice })
    });
    if (!r.ok) throw new Error(`AI ${r.status}`);
    return (await r.json()).choices[0].message;
  };
  try {
    const first = await call({ type: 'function', function: { name: 'get_order' } });
    const use = first.tool_calls[0];
    messages.push({ role: 'assistant', tool_calls: first.tool_calls }, { role: 'tool', tool_call_id: use.id,
      content: JSON.stringify({ status: order.status, etaMinutes: eta, delayReason: fallback.reason }) });
    const reply = (await call('none')).content;
    const wrong = ['PLACED', 'ACCEPTED', 'READY', 'PICKED.UP', 'DELIVERED', 'CANCELLED']
      .some(s => !new RegExp(s).test(order.status) && new RegExp(`\\b${s}\\b`, 'i').test(reply));
    // The only number the model was given is the ETA, so any other number is invented
    const madeUp = (reply?.match(/\d+/g) ?? []).some(n => eta == null || Number(n) !== eta);
    return reply && !wrong && !madeUp ? { ...fallback, answer: reply, source: 'ai' } : fallback;
  } catch (e) {
    console.error('AI fallback:', e.message);
    return fallback;
  }
}