import crypto from "crypto";

function base64url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

async function getAccessToken(email, privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      iss: email,
      scope: "https://www.googleapis.com/auth/spreadsheets",
      aud: "https://oauth2.googleapis.com/token",
      exp: now + 3600,
      iat: now,
    })
  );

  const unsigned = `${header}.${payload}`;
  const normalizedKey = privateKey.replace(/\\n/g, "\n");
  const sign = crypto.createSign("RSA-SHA256");
  sign.update(unsigned);
  const signature = sign
    .sign(normalizedKey, "base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

  const jwt = `${unsigned}.${signature}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });

  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || "Falha ao autenticar no Google");
  }
  return data.access_token;
}

async function gerarProximoId(sheetId, token, aba = "LANCAMENTOS") {
  const colunaRange = encodeURIComponent(`${aba}!A2:A`);
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${colunaRange}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) return "OP0001";

  const data = await res.json();
  const linhas = Array.isArray(data.values) ? data.values : [];
  let maiorSeq = 0;

  // Considera apenas IDs OP00xx até 999 para ignorar legados como OP 1590 ou saltos de teste
  for (const linha of linhas) {
    const valor = String(linha?.[0] || "").trim();
    const match = valor.match(/^OP\s*0*(\d+)$/i);
    if (match) {
      const numero = Number(match[1]);
      if (numero > maiorSeq && numero < 1000) {
        maiorSeq = numero;
      }
    }
  }

  return `OP${String(maiorSeq + 1).padStart(4, "0")}`;
}

function normalizarData(dataStr, fallbackDate) {
  const v = String(dataStr || "").trim();
  const iso = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    const ano = Number(iso[1]) < 2020 ? fallbackDate.slice(0, 4) : iso[1];
    return `${ano}-${iso[2]}-${iso[3]}`;
  }
  const br = v.match(/^(\d{2})\/(\d{2})\/(\d{2,4})$/);
  if (br) {
    const anoBr = br[3].length === 2 ? `20${br[3]}` : br[3];
    const ano = Number(anoBr) < 2020 ? fallbackDate.slice(0, 4) : anoBr;
    return `${ano}-${br[2]}-${br[1]}`;
  }
  return fallbackDate;
}

function normalizarHora(horaStr, fallbackHora) {
  const v = String(horaStr || "").trim();
  if (/^([01]?\d|2[0-3]):([0-5]\d)$/.test(v)) {
    return `${v.padStart(5, "0")}:00`;
  }
  if (/^([01]?\d|2[0-3]):([0-5]\d):([0-5]\d)$/.test(v)) {
    const [h, m, s] = v.split(":");
    return `${h.padStart(2, "0")}:${m}:${s}`;
  }
  return fallbackHora;
}

function descobrirTurno(horaStr) {
  const h = parseInt(String(horaStr || "").split(":")[0], 10);
  if (Number.isNaN(h)) return "";
  if (h >= 6 && h < 12) return "Manhã";
  if (h >= 12 && h < 18) return "Tarde";
  return "Noite";
}

function numeroOuZero(valor) {
  if (valor === undefined || valor === null || String(valor).trim() === "") return 0;
  const n = Number(String(valor).replace(",", "."));
  return Number.isNaN(n) ? 0 : n;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Método não permitido" });
  }

  try {
    const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    const privateKey = process.env.GOOGLE_PRIVATE_KEY;
    const sheetId = process.env.GOOGLE_SHEET_ID;

    if (!email || !privateKey || !sheetId) {
      return res.status(500).json({ ok: false, error: "Variáveis de ambiente incompletas" });
    }

    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const agora = new Date();
    const token = await getAccessToken(email, privateKey);

    const aba = "LANCAMENTOS";
    const idSequencial = await gerarProximoId(sheetId, token, aba);

    const fallbackDate = agora.toISOString().slice(0, 10);
    const fallbackHora = agora.toTimeString().slice(0, 8);

    const dataStr = normalizarData(body.data, fallbackDate);
    const horaStr = normalizarHora(body.hora, fallbackHora);
    const turno = body.turno || descobrirTurno(horaStr);

    const values = [
      idSequencial,                        // A: ID
      dataStr,                             // B: DATA
      horaStr,                             // C: HORA
      body.operador || "",                 // D: OPERADOR/MATRICULA
      body.equipamento || "",              // E: EQUIPAMENTO
      body.categoria || "",                // F: CATEGORIA
      body.descricao || "",                // G: DESCRIÇÃO DO RELATO
      numeroOuZero(body.diesel),           // H: DIESEL (LITROS)
      numeroOuZero(body.oleoMineral),      // I: OLEO MINERAL (LITROS)
      numeroOuZero(body.arla),             // J: ARLA
      numeroOuZero(body.outrosOleos),      // K: OUTROS OLEOS/ESPECIFICOS(LITROS)
      numeroOuZero(body.gasolina),         // L: GASOLINA
      numeroOuZero(body.fertilizantes),    // M: FERTILIZANTES/SEMENTES(INSUMOS)
      numeroOuZero(body.suplementos),      // N: SUPLEMENTOS/LIMPZAS(DESPESAS GERAIS
      body.local || "",                    // O: OPERAÇÃO/LOCAL
      body.status || "em operação",        // P: STATUS
      turno,                               // Q: TURNO
      body.manutencao || "tudo ok",        // R: TIPO DE MANUTENÇÃO/OPERAÇÃO
      body.ocorrencias || "tudo ok",       // S: STATUS DE PESSOAL/OCORRENCIAS
    ];

    const range = encodeURIComponent(`${aba}!A:S`);
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${range}:append?valueInputOption=USER_ENTERED`;
    const sheetRes = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ values: [values] }),
    });

    const result = await sheetRes.json();
    if (!sheetRes.ok) {
      return res.status(sheetRes.status).json({ ok: false, error: result });
    }

    return res.status(200).json({ ok: true, id: idSequencial, updates: result.updates });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
}
