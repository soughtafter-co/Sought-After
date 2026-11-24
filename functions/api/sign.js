// Sought After Co. — client agreement signing.
// Cloudflare Pages Function: POST /api/sign
//
// A client opens /start/<client>/, reads the agreement, types their name and
// checks "I agree". This function:
//   1. fingerprints the exact agreement text on the page (SHA-256), so we can
//      always prove which version was signed,
//   2. opens a Stripe Checkout for the start payment, with the signature
//      record (name, email, time, IP, version, fingerprint) stored on the
//      payment and printed on the invoice + receipt Stripe emails the client.
//
// To onboard a new client: copy /start/rampart/ to /start/<client>/, edit the
// agreement text, and add an entry to CLIENTS below. Bump `version` any time
// the agreement text changes.

const CLIENTS = {
  rampart: {
    business: "Rampart Range Hauling",
    agreement: "Rampart 90-Day Working Agreement",
    version: "2026-11-24",
    cents: 125000,
    product: "Rampart Hauling: 90-day plan, start payment (1 of 2)",
    desc: "Message, new website, Google Business Profile, lead system, follow-up and first Meta ads. Second $1,250 is due when the new site goes live.",
    image: "launch",
  },
};

function form(params) {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function clean(s, max = 120) {
  return String(s || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Pulls the agreement out of the live page so the fingerprint always matches
// exactly what the client saw.
async function agreementFingerprint(env, origin, key) {
  const res = await env.ASSETS.fetch(new Request(`${origin}/start/${key}/`));
  const html = await res.text();
  const m = html.match(/<!--AGREEMENT START-->([\s\S]*?)<!--AGREEMENT END-->/);
  if (!m) return null;
  const text = m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return sha256(text);
}

export async function onRequestPost({ request, env }) {
  if (!env.STRIPE_SECRET_KEY) {
    return json({ error: "Payments aren't switched on yet. Please email hello@soughtafter.design." }, 503);
  }

  let data;
  try {
    data = await request.json();
  } catch {
    return json({ error: "Bad request." }, 400);
  }

  const key = clean(data.client, 40);
  const client = Object.prototype.hasOwnProperty.call(CLIENTS, key) ? CLIENTS[key] : null;
  if (!client) return json({ error: "This signing link isn't valid. Please email hello@soughtafter.design." }, 400);

  const name = clean(data.name, 80);
  const email = clean(data.email, 120);
  if (name.length < 3 || !/\s/.test(name)) return json({ error: "Please type your full name (first and last)." }, 400);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "Please add a valid email." }, 400);
  if (data.agree !== true) return json({ error: "Please check the box to sign." }, 400);

  const origin = new URL(request.url).origin;
  const hash = await agreementFingerprint(env, origin, key);
  if (!hash) return json({ error: "Couldn't load the agreement. Please try again." }, 400);

  const now = new Date();
  const signedAtIso = now.toISOString();
  const signedAtLocal = now.toLocaleString("en-US", {
    timeZone: "America/Denver", month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });
  const ip = request.headers.get("cf-connecting-ip") || "";
  const ua = clean(request.headers.get("user-agent"), 300);
  const versionLabel = `v${client.version} · ${hash.slice(0, 12)}`;

  const signature = {
    agreement: client.agreement,
    agreement_version: client.version,
    agreement_sha256: hash,
    signed_name: name,
    signed_email: email,
    signed_at: signedAtIso,
    signer_ip: ip,
    signer_user_agent: ua,
  };

  const params = {
    mode: "payment",
    customer_email: email,
    success_url: `${origin}/start/${key}/?signed=1&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/start/${key}/`,
    "line_items[0][quantity]": 1,
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": client.cents,
    "line_items[0][price_data][product_data][name]": client.product,
    "line_items[0][price_data][product_data][description]": client.desc,
    "line_items[0][price_data][product_data][images][0]": `${origin}/assets/pay/${client.image}.png`,
    "branding_settings[display_name]": "Sought After Co.",
    "branding_settings[background_color]": "#EFE9E0",
    "branding_settings[button_color]": "#B17458",
    "branding_settings[border_style]": "rounded",
    "branding_settings[font_family]": "nunito",
    "branding_settings[icon][type]": "url",
    "branding_settings[icon][url]": `${origin}/assets/pay/brand-icon.png`,
    "branding_settings[logo][type]": "url",
    "branding_settings[logo][url]": `${origin}/assets/pay/brand-logo.png`,
    "custom_text[submit][message]": `Agreement signed by ${name}. Your receipt includes the signature record.`,
    "invoice_creation[enabled]": "true",
    "invoice_creation[invoice_data][description]": client.product,
    "invoice_creation[invoice_data][custom_fields][0][name]": "Agreement",
    "invoice_creation[invoice_data][custom_fields][0][value]": client.agreement,
    "invoice_creation[invoice_data][custom_fields][1][name]": "Signed by",
    "invoice_creation[invoice_data][custom_fields][1][value]": name,
    "invoice_creation[invoice_data][custom_fields][2][name]": "Signed",
    "invoice_creation[invoice_data][custom_fields][2][value]": signedAtLocal,
    "invoice_creation[invoice_data][custom_fields][3][name]": "Version",
    "invoice_creation[invoice_data][custom_fields][3][value]": versionLabel,
    "invoice_creation[invoice_data][footer]": `Signed electronically at soughtafter.design/start/${key}. Full fingerprint: ${hash}. Questions: hello@soughtafter.design`,
    "payment_intent_data[description]": client.product,
    "metadata[plan]": `start-${key}`,
    "metadata[business]": client.business,
  };
  for (const [k, v] of Object.entries(signature)) {
    params[`metadata[${k}]`] = v;
    params[`payment_intent_data[metadata][${k}]`] = v;
    params[`invoice_creation[invoice_data][metadata][${k}]`] = v;
  }

  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form(params),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.url) {
    console.log("Stripe error", res.status, out && out.error && out.error.message);
    return json({ error: "Couldn't open checkout. Please try again or email hello@soughtafter.design." }, 400);
  }
  return json({ url: out.url, signed_at: signedAtLocal, version: versionLabel });
}

export async function onRequest() {
  return json({ error: "Method not allowed." }, 405);
}
