// Synoxa Móvil: consulta de lo que sube Synoxa (escritorio) a Firestore. Solo lectura.
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail,
} from "https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, doc, getDoc, getDocs, collection,
} from "https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js";
import { firebaseConfig } from "./config.js";

const VERSION_APP = "1.2.0";
const MESES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre",
  "Noviembre", "Diciembre"];
const TIPOS = { I: "Ingreso", E: "Egreso", P: "Pago", N: "Nómina", T: "Traslado", R: "Retención" };
const PESTANAS = [["resumen", "Resumen"], ["iva", "IVA"], ["isr", "ISR"], ["alertas", "Alertas"],
  ["cfdi", "Buscar CFDI"], ["sat", "Constancia"]];
const MAX_RESULTADOS = 200;

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
let db;
try { db = initializeFirestore(app, { localCache: persistentLocalCache() }); }
catch { db = initializeFirestore(app, {}); }

const raiz = document.getElementById("app");
const E = {   // estado
  usuario: null, perfil: null, empresas: {}, anios: {}, cfdi: {}, cargado: false,
  rfc: null, pestana: "resumen", anio: null, mes: null, vistaIva: "mes", vistaIsr: "mes",
  busqueda: "", filtroSentido: "", filtroTipo: "", filtroEstatus: "", filtroEmpresas: "",
};

// ------------------------------------------------------------------ utilidades
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;",
  '"': "&quot;", "'": "&#39;" }[c]));
const fmt = new Intl.NumberFormat("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dinero = (v) => (typeof v === "number" ? fmt.format(v) : "");
const pesos = (v) => (typeof v === "number" ? "$" + fmt.format(v) : "");
const pct = (v) => (typeof v === "number" ? (v * 100).toFixed(2) + "%" : "");
const coef = (v) => (typeof v === "number" ? v.toFixed(4) : "");
const fecha = (t) => { if (!t) return ""; const [a, m, d] = t.slice(0, 10).split("-"); return `${d}/${m}/${a}`; };
const fechaHora = (t) => (t ? `${fecha(t)} ${t.slice(11, 16)}` : "");
const iniciales = (n) => (n || "?").replace(/\b(S\.?A\.?|DE|C\.?V\.?|S\.? DE R\.?L\.?)\b/gi, "").trim()
  .split(/\s+/).slice(0, 2).map((p) => p[0] || "").join("").toUpperCase() || "?";
const norm = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const leerDatos = (snap) => { if (!snap.exists()) return null; try { return JSON.parse(snap.data().datos); } catch { return null; } };

const ICONOS = {
  atras: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
  salir: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>',
  recargar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>',
  lupa: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
};

function toast(t) {
  const d = document.createElement("div");
  d.className = "toast"; d.textContent = t; document.body.appendChild(d);
  setTimeout(() => d.remove(), 2200);
}

function barra(titulo, sub, atras) {
  return `<header class="barra">
    ${atras ? `<button class="icono-btn" data-accion="atras" aria-label="Regresar">${ICONOS.atras}</button>` : ""}
    <h1>${esc(titulo)}${sub ? `<small>${esc(sub)}</small>` : ""}</h1>
    <button class="icono-btn" data-accion="recargar" aria-label="Actualizar">${ICONOS.recargar}</button>
    ${atras ? "" : `<button class="icono-btn" data-accion="salir" aria-label="Cerrar sesión">${ICONOS.salir}</button>`}
  </header>`;
}

// ------------------------------------------------------------------ datos
async function cargarTodo(forzar = false) {
  if (E.cargado && !forzar) return;
  const uid = E.usuario.uid;
  const [p, emps] = await Promise.all([
    getDoc(doc(db, "usuarios", uid)),
    getDocs(collection(db, "usuarios", uid, "empresas")),
  ]);
  E.perfil = leerDatos(p);
  E.empresas = {};
  emps.forEach((s) => { const d = leerDatos(s); if (d) E.empresas[s.id] = d; });
  if (forzar) { E.anios = {}; E.cfdi = {}; limpiarPdfs(); }
  E.cargado = true;
}

// ---- PDF de Constancia y Opinión (Synoxa 1.3.0 los sube en empresas/{rfc}/pdf/{csf|opinion})
const PDFS = {};   // "rfc/tipo" -> {url, archivo, nombre} | null (no hay)
function limpiarPdfs() {
  for (const k of Object.keys(PDFS)) { if (PDFS[k]?.url) URL.revokeObjectURL(PDFS[k].url); delete PDFS[k]; }
}
async function cargarPdf(rfc, tipo) {
  const k = `${rfc}/${tipo}`;
  if (!(k in PDFS)) {
    const d = leerDatos(await getDoc(doc(db, "usuarios", E.usuario.uid, "empresas", rfc, "pdf", tipo)));
    if (!d?.pdf) { PDFS[k] = null; return null; }
    const bin = atob(d.pdf), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const nombre = d.nombre || `${tipo} ${rfc}.pdf`;
    const blob = new Blob([bytes], { type: "application/pdf" });
    let archivo = null;
    try { archivo = new File([blob], nombre, { type: "application/pdf" }); } catch {}
    PDFS[k] = { url: URL.createObjectURL(blob), archivo, nombre };
  }
  return PDFS[k];
}
function abrirPdf(p) {
  const a = document.createElement("a");
  a.href = p.url; a.target = "_blank"; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
}
function descargarPdf(p) {
  const a = document.createElement("a");
  a.href = p.url; a.download = p.nombre;
  document.body.appendChild(a); a.click(); a.remove();
}
async function compartirPdf(p, titulo) {
  if (p.archivo && navigator.canShare && navigator.canShare({ files: [p.archivo] })) {
    try { await navigator.share({ files: [p.archivo], title: titulo }); } catch (e) { if (e?.name !== "AbortError") descargarPdf(p); }
  } else {
    descargarPdf(p); toast("PDF descargado");
  }
}
function botonesPdf(emp, tipo) {
  if (!emp.docs_sat?.[tipo]?.pdf) return "";
  return `<div class="acciones"><button class="btn suave" data-pdf="${tipo}" data-pdf-accion="ver">Ver PDF</button>
    <button class="btn suave" data-pdf="${tipo}" data-pdf-accion="compartir">Compartir</button></div>`;
}

async function datosAnio(rfc, anio) {
  const k = `${rfc}/${anio}`;
  if (!(k in E.anios)) {
    E.anios[k] = leerDatos(await getDoc(doc(db, "usuarios", E.usuario.uid, "empresas", rfc, "anios", String(anio))));
  }
  return E.anios[k];
}

async function cfdiAnio(rfc, anio) {
  const emp = E.empresas[rfc];
  const partes = Object.entries(emp.cfdi || {}).filter(([mes]) => mes.startsWith(anio + "-"));
  const pend = [];
  for (const [mes, n] of partes) {
    for (let k = 0; k < n; k++) {
      const id = `${mes}_${k}`;
      const clave = `${rfc}/${id}`;
      if (!(clave in E.cfdi)) {
        pend.push(getDoc(doc(db, "usuarios", E.usuario.uid, "empresas", rfc, "cfdi", id))
          .then((s) => { E.cfdi[clave] = leerDatos(s)?.filas || []; }));
      }
    }
  }
  await Promise.all(pend);
  const filas = [];
  for (const [mes, n] of partes) for (let k = 0; k < n; k++) filas.push(...(E.cfdi[`${rfc}/${mes}_${k}`] || []));
  return filas;
}

function aniosEmpresa(emp) { return (emp.anios || []).map((a) => a.anio).sort((a, b) => b - a); }

// ------------------------------------------------------------------ navegación
function ir(hash) { if (location.hash !== hash) location.hash = hash; else pintar(); }
window.addEventListener("hashchange", () => pintar());

function ruta() {
  const p = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (p[0] === "e" && p[1]) return { vista: "empresa", rfc: decodeURIComponent(p[1]), pestana: p[2] || "resumen" };
  return { vista: "inicio" };
}

async function pintar() {
  if (!E.usuario) return pintarAcceso();
  const r = ruta();
  try {
    if (!E.cargado) {
      raiz.innerHTML = barra("Synoxa Móvil") + `<main><div class="cargando"><div class="giro"></div>Cargando empresas ...</div></main>`;
      await cargarTodo();
    }
    if (r.vista === "empresa" && E.empresas[r.rfc]) {
      if (E.rfc !== r.rfc) {
        E.rfc = r.rfc;
        const anios = aniosEmpresa(E.empresas[r.rfc]);
        E.anio = anios[0] || new Date().getFullYear();
        E.mes = null;
        E.busqueda = ""; E.filtroSentido = ""; E.filtroTipo = ""; E.filtroEstatus = "";
      }
      E.pestana = PESTANAS.some(([k]) => k === r.pestana) ? r.pestana : "resumen";
      return await pintarEmpresa();
    }
    pintarInicio();
  } catch (e) {
    console.error(e);
    raiz.innerHTML = barra("Synoxa Móvil") + `<main><div class="tarjeta"><h3>No se pudo cargar</h3>
      <p class="nota">${esc(mensajeError(e))}</p><button class="btn suave" data-accion="recargar">Reintentar</button></div></main>`;
  }
}

function mensajeError(e) {
  const c = e?.code || "";
  if (c.includes("permission-denied")) return "Firebase rechazó la consulta: revisa las reglas de seguridad de Firestore (paso 4 de la guía).";
  if (c.includes("unavailable")) return "Sin conexión. Se muestra lo guardado en el teléfono cuando lo hay.";
  if (c.includes("invalid-credential") || c.includes("wrong-password") || c.includes("user-not-found")) return "Correo o contraseña incorrectos.";
  if (c.includes("too-many-requests")) return "Demasiados intentos. Espera unos minutos.";
  if (c.includes("invalid-api-key") || c.includes("api-key")) return "La app no tiene bien configurado config.js (apiKey).";
  if (c.includes("network")) return "Sin conexión a internet.";
  return e?.message || String(e);
}

// ------------------------------------------------------------------ acceso
// El QR de Synoxa abre: <app>/#v=<código>. El código trae el acceso de la cuenta del equipo.
const ES_IOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const INSTALADA = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
let codigoPendiente = null;
let avisoInstalar = false;
let eventoInstalar = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); eventoInstalar = e; });

function leerCodigo(texto) {
  const t = String(texto || "").trim();
  const m = t.match(/[#?&]v=([A-Za-z0-9_-]+)/) || t.match(/^([A-Za-z0-9_-]{20,})$/);
  if (!m) return null;
  try {
    const b = m[1].replace(/-/g, "+").replace(/_/g, "/");
    const d = JSON.parse(atob(b + "===".slice((b.length + 3) % 4)));
    return d.e && d.p ? { correo: d.e, pwd: d.p, texto: m[1] } : null;
  } catch { return null; }
}

(function tomarCodigoDeLaDireccion() {
  const c = leerCodigo(location.hash);
  if (c) { codigoPendiente = c; history.replaceState(null, "", location.pathname); }
})();

async function entrarConCodigo(c) {
  if (auth.currentUser && auth.currentUser.email !== c.correo) await signOut(auth);
  await signInWithEmailAndPassword(auth, c.correo, c.pwd);
  try { sessionStorage.setItem("synoxa-enlace", `${location.origin}${location.pathname}#v=${c.texto}`); } catch {}
  avisoInstalar = !INSTALADA;
}

function pintarAcceso(error = "") {
  raiz.innerHTML = `<div class="acceso"><form id="f-acceso" autocomplete="off">
    <img src="iconos/icono-192.png" alt="">
    <h2>Synoxa Móvil</h2>
    <p class="sub">Para entrar, en tu PC abre <b>Synoxa &gt; Herramientas &gt; Synoxa Móvil</b> y escanea el
      código QR con la cámara del celular.</p>
    ${INSTALADA && ES_IOS ? `<div class="aviso">En iPhone la app de inicio no comparte la sesión con Safari.
      En Synoxa presiona <b>Copiar enlace</b>, mándatelo (WhatsApp o correo), cópialo y pégalo aquí.</div>` : ""}
    <label class="campo" for="enlace">¿Te enviaste el enlace? Pégalo aquí</label>
    <input class="texto" id="enlace" placeholder="https://…#v=…" autocapitalize="off" autocorrect="off" spellcheck="false">
    <button class="btn primario" type="submit">Entrar</button>
    <div class="error" id="err">${esc(error)}</div>
    <details style="margin-top:14px"><summary class="nota" style="cursor:pointer">Entrar con correo y contraseña</summary>
      <label class="campo" for="correo">Correo</label>
      <input class="texto" id="correo" type="email" autocomplete="username" inputmode="email">
      <label class="campo" for="pwd">Contraseña</label>
      <input class="texto" id="pwd" type="password" autocomplete="current-password">
      <button class="btn suave" type="button" id="b-correo" style="width:100%;margin-top:10px">Entrar con correo</button>
    </details>
  </form></div>`;
  const f = document.getElementById("f-acceso");
  const err = (t) => { document.getElementById("err").textContent = t; };
  f.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const c = leerCodigo(f.enlace.value);
    if (!c) { err("Ese enlace no es válido. Cópialo completo desde Synoxa (botón Copiar enlace)."); return; }
    const b = f.querySelector("button[type=submit]"); b.disabled = true; b.textContent = "Entrando ...";
    try { await entrarConCodigo(c); }
    catch (e) { err(mensajeCodigo(e)); b.disabled = false; b.textContent = "Entrar"; }
  });
  document.getElementById("b-correo").addEventListener("click", async () => {
    try { await signInWithEmailAndPassword(auth, f.correo.value.trim(), f.pwd.value); }
    catch (e) { err(mensajeError(e)); }
  });
}

function mensajeCodigo(e) {
  const c = e?.code || "";
  if (c.includes("invalid-credential") || c.includes("wrong-password") || c.includes("user-not-found")) {
    return "Este código ya no sirve (se desvincularon los celulares). Escanea el código nuevo en Synoxa.";
  }
  return mensajeError(e);
}

function tarjetaInstalar() {
  if (!avisoInstalar || INSTALADA) return "";
  let enlace = ""; try { enlace = sessionStorage.getItem("synoxa-enlace") || ""; } catch {}
  if (ES_IOS) {
    return `<div class="tarjeta" style="border-left:4px solid var(--teal)"><h3>¡Listo, celular vinculado!</h3>
      <p class="nota" style="margin:0 0 8px">Para tenerla como app en el iPhone:</p>
      <p style="margin:0 0 6px">1. Toca <b>Copiar enlace de acceso</b>.</p>
      <p style="margin:0 0 6px">2. En Safari toca <b>Compartir</b> &gt; <b>Agregar a inicio</b>.</p>
      <p style="margin:0 0 10px">3. Abre Synoxa desde tu pantalla de inicio y pega el enlace.</p>
      <div class="acciones"><button class="btn suave" data-copiar-enlace="${esc(enlace)}">Copiar enlace de acceso</button>
      <button class="btn suave" data-accion="ocultar-instalar">Después</button></div></div>`;
  }
  return `<div class="tarjeta" style="border-left:4px solid var(--teal)"><h3>¡Listo, celular vinculado!</h3>
    <p class="nota" style="margin:0 0 10px">Agrega Synoxa a tu pantalla de inicio para abrirla como app.</p>
    <div class="acciones">${eventoInstalar ? `<button class="btn suave" data-accion="instalar">Instalar app</button>`
      : `<span class="nota">En Chrome: menú ⋮ &gt; <b>Instalar app</b> o <b>Agregar a la pantalla principal</b>.</span>`}
    <button class="btn suave" data-accion="ocultar-instalar">Después</button></div></div>`;
}

// ------------------------------------------------------------------ inicio
function nivelEmpresa(emp) {
  const a = (emp.anios || []).find((x) => x.anio === Math.max(...aniosEmpresa(emp)));
  return a || { alertas: 0, altas: 0 };
}

function chipDocs(emp) {
  const csf = emp.docs_sat?.csf, op = emp.docs_sat?.opinion;
  const out = [];
  if (op?.resultado) {
    const neg = /negativ/i.test(op.resultado);
    out.push(`<span class="chip ${neg ? "alta" : "ok"}">32-D ${esc(op.resultado)}</span>`);
  }
  if (csf?.resultado && !/activo/i.test(csf.resultado) && csf.resultado !== "Descargada") {
    out.push(`<span class="chip alta">CSF ${esc(csf.resultado)}</span>`);
  }
  return out.join(" ");
}

function pintarInicio() {
  const lista = Object.values(E.empresas).sort((a, b) => (a.razon || a.rfc).localeCompare(b.razon || b.rfc));
  const q = norm(E.filtroEmpresas);
  const vis = lista.filter((e) => !q || norm(e.rfc + " " + e.razon).includes(q));
  let html = barra("Synoxa Móvil", E.perfil?.ultima ? `Sincronizado ${fechaHora(E.perfil.ultima)}` : E.usuario.email);
  html += "<main>" + tarjetaInstalar();
  if (!lista.length) {
    html += `<div class="tarjeta vacio"><h3>Todavía no hay empresas</h3>
      <p>Synoxa está subiendo la información de tus empresas. En unos minutos toca el botón de actualizar (↻).
      Si no aparece, en Synoxa (PC) abre <b>Herramientas &gt; Synoxa Móvil</b> y presiona <b>Sincronizar ahora</b>.</p></div>`;
  } else {
    if (lista.length > 6) {
      html += `<div class="buscador">${ICONOS.lupa}<input class="texto" id="f-emp" placeholder="Buscar empresa o RFC"
        value="${esc(E.filtroEmpresas)}"></div>`;
    }
    for (const e of vis) {
      const n = nivelEmpresa(e);
      const chip = n.altas ? `<span class="chip alta">${n.altas} urgente${n.altas > 1 ? "s" : ""}</span>`
        : n.alertas ? `<span class="chip media">${n.alertas} alerta${n.alertas > 1 ? "s" : ""}</span>`
          : `<span class="chip ok">Sin alertas</span>`;
      html += `<button class="empresa" data-ir="#/e/${encodeURIComponent(e.rfc)}/resumen">
        <div class="avatar">${esc(iniciales(e.razon || e.rfc))}</div>
        <div class="info"><div class="nombre">${esc(e.razon || e.rfc)}</div>
          <div class="rfc">${esc(e.rfc)} ${chipDocs(e)}</div></div>${chip}</button>`;
    }
    if (!vis.length) html += `<div class="vacio">Ninguna empresa coincide.</div>`;
  }
  const quien = /@movil\.synoxa\.app$/i.test(E.usuario.email || "") ? (E.perfil?.contador || "Equipo vinculado") : E.usuario.email;
  html += `<p class="pie">${esc(quien)}${E.perfil?.equipo ? " · " + esc(E.perfil.equipo) : ""}
    ${E.perfil?.version ? " · Synoxa " + esc(E.perfil.version) : ""}<br>Synoxa Móvil ${VERSION_APP}</p></main>`;
  raiz.innerHTML = html;
  const fe = document.getElementById("f-emp");
  if (fe) fe.addEventListener("input", () => { E.filtroEmpresas = fe.value; const p = fe.selectionStart; pintarInicio();
    const n = document.getElementById("f-emp"); n.focus(); n.setSelectionRange(p, p); });
}

// ------------------------------------------------------------------ empresa
function selectorPeriodo(meses, conMes = true) {
  const emp = E.empresas[E.rfc];
  const anios = aniosEmpresa(emp);
  if (E.mes === null || E.mes > meses) E.mes = Math.max(1, meses);
  return `<div class="periodo">
    <select class="texto" id="sel-anio">${anios.map((a) => `<option ${a === E.anio ? "selected" : ""}>${a}</option>`).join("")}</select>
    ${conMes ? `<select class="texto" id="sel-mes">${Array.from({ length: meses }, (_, i) =>
      `<option value="${i + 1}" ${i + 1 === E.mes ? "selected" : ""}>${MESES[i]}</option>`).join("")}</select>` : ""}
  </div>`;
}

async function pintarEmpresa() {
  const emp = E.empresas[E.rfc];
  const cab = barra(emp.razon || emp.rfc, emp.rfc, true) + `<main><nav class="pestanas">${PESTANAS.map(([k, t]) =>
    `<button class="${k === E.pestana ? "activa" : ""}" data-ir="#/e/${encodeURIComponent(E.rfc)}/${k}">${t}</button>`).join("")}</nav>`;
  raiz.innerHTML = cab + `<div class="cargando"><div class="giro"></div>Cargando ...</div></main>`;
  let cuerpo = "";
  if (E.pestana === "sat") {
    cuerpo = vistaSat(emp);
    // se bajan de una vez para que "Ver PDF" y "Compartir" respondan al primer toque
    for (const t of ["csf", "opinion"]) if (emp.docs_sat?.[t]?.pdf) cargarPdf(E.rfc, t).catch(() => {});
  }
  else if (E.pestana === "cfdi") cuerpo = await vistaCfdi(emp);
  else {
    const d = await datosAnio(E.rfc, E.anio);
    if (!d) cuerpo = `<div class="tarjeta vacio">No hay datos de ${E.anio}. Sincroniza desde Synoxa.</div>`;
    else if (E.pestana === "iva") cuerpo = vistaIva(d);
    else if (E.pestana === "isr") cuerpo = vistaIsr(d);
    else if (E.pestana === "alertas") cuerpo = vistaAlertas(d);
    else cuerpo = vistaResumen(emp, d);
  }
  raiz.innerHTML = cab + cuerpo + `</main>`;
  enlazarEmpresa();
  const nav = raiz.querySelector("nav.pestanas .activa");
  if (nav) nav.scrollIntoView({ inline: "center", block: "nearest" });
}

function enlazarEmpresa() {
  const a = document.getElementById("sel-anio"), m = document.getElementById("sel-mes");
  if (a) a.addEventListener("change", () => { E.anio = +a.value; E.mes = null; pintarEmpresa(); });
  if (m) m.addEventListener("change", () => { E.mes = +m.value; pintarEmpresa(); });
  const q = document.getElementById("q-cfdi");
  if (q) {
    let t;
    q.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => { E.busqueda = q.value; pintarResultados(); }, 200); });
  }
}

// ---- resumen
function vistaResumen(emp, d) {
  const meses = d.hasta_mes || 12;
  let h = selectorPeriodo(meses);
  const i = E.mes - 1;
  const mesKey = `${E.anio}-${String(E.mes).padStart(2, "0")}`;
  const r = (emp.meses || {})[mesKey] || {};
  const ivaRes = d.iva?.resultado?.[i];
  const isrPag = d.isr?.a_pagar?.[i];
  h += `<div class="kpis">
    <div class="kpi"><div class="et">Emitidos</div><div class="val num">${pesos(r.emitido_total ?? 0)}</div>
      <div class="sub">${r.emitidos ?? 0} facturas del mes</div></div>
    <div class="kpi"><div class="et">Recibidos</div><div class="val num">${pesos(r.recibido_total ?? 0)}</div>
      <div class="sub">${r.recibidos ?? 0} facturas del mes</div></div>
    <div class="kpi ${ivaRes > 0 ? "cargo" : ivaRes < 0 ? "favor" : ""}"><div class="et">IVA ${ivaRes < 0 ? "a favor" : "a cargo"}</div>
      <div class="val num">${typeof ivaRes === "number" ? pesos(Math.abs(ivaRes)) : "—"}</div><div class="sub">Determinación del mes</div></div>
    <div class="kpi ${isrPag > 0 ? "cargo" : ""}"><div class="et">ISR a pagar</div>
      <div class="val num">${typeof isrPag === "number" ? pesos(isrPag) : "—"}</div>
      <div class="sub">${esc(d.isr?.regimen ? "Régimen " + d.isr.regimen : (d.isr_error ? "No se calculó" : ""))}</div></div>
  </div>`;
  if (r.cancelados) h += `<div class="aviso">${r.cancelados} CFDI cancelado(s) en el mes.</div>`;
  const al = (d.alertas || []).filter((x) => x.nivel !== "info");
  h += `<div class="tarjeta"><h3>Alertas de ${E.anio}</h3>`;
  if (!al.length) h += `<p class="nota">Sin alertas importantes.</p>`;
  for (const x of al.slice(0, 5)) {
    h += `<div class="dato"><span>${esc(x.titulo)}</span><span><span class="chip ${x.nivel}">${x.n}</span></span></div>`;
  }
  if (al.length) h += `<div class="acciones"><button class="btn suave" data-ir="#/e/${encodeURIComponent(E.rfc)}/alertas">Ver alertas</button></div>`;
  h += `</div>`;
  const docs = chipDocs(emp);
  h += `<div class="tarjeta"><h3>Documentos SAT</h3>${docs ? `<p>${docs}</p>` : ""}
    <div class="dato"><span>Constancia</span><span>${esc(emp.docs_sat?.csf ? `${emp.docs_sat.csf.resultado} · ${fecha(emp.docs_sat.csf.fecha)}` : "Sin descargar")}</span></div>
    <div class="dato"><span>Opinión 32-D</span><span>${esc(emp.docs_sat?.opinion ? `${emp.docs_sat.opinion.resultado} · ${fecha(emp.docs_sat.opinion.fecha)}` : "Sin descargar")}</span></div></div>`;
  return h;
}

// ---- renglones (IVA e ISR)
function renglones(filas, i) {
  let h = `<div class="renglones">`;
  for (const f of filas) {
    if (f.t) { h += `<div class="titulo-sec">${esc(f.t)}</div>`; continue; }
    const v = f.v?.[i];
    const txt = f.p === "c" ? coef(v) : f.p ? pct(v) : dinero(v);
    h += `<div class="renglon ${f.b ? "b" : ""} ${!v ? "cero" : ""}"><span class="e">${esc(f.e)}
      ${f.f ? `<span class="fund">${esc(f.f)}</span>` : ""}</span><span class="v num">${txt}</span></div>`;
  }
  return h + `</div>`;
}

function tablaAnual(etiqueta, valores, meses) {
  let h = `<div class="renglones"><table class="anual"><tbody>`;
  let suma = 0;
  for (let i = 0; i < meses; i++) {
    const v = valores?.[i] ?? 0; suma += v;
    h += `<tr><th>${MESES[i]}</th><td class="num" style="color:${v > 0 ? "var(--rojo)" : v < 0 ? "var(--verde)" : "var(--gris-2)"}">${dinero(v)}</td></tr>`;
  }
  return h + `<tr><th><b>Total</b></th><td class="num"><b>${dinero(suma)}</b></td></tr></tbody></table></div>
    <p class="nota">${esc(etiqueta)}. Positivo: a cargo · negativo: a favor.</p>`;
}

function conmutador(id, actual) {
  return `<div class="conmutador" data-conm="${id}">
    <button class="${actual === "mes" ? "activa" : ""}" data-vista="mes">Papel del mes</button>
    <button class="${actual === "anio" ? "activa" : ""}" data-vista="anio">Año</button></div>`;
}

function vistaIva(d) {
  if (!d.iva) return `<div class="tarjeta">No se calculó el IVA: ${esc(d.iva_error || "sin datos")}</div>`;
  const meses = d.iva.meses;
  let h = selectorPeriodo(meses, E.vistaIva === "mes") + conmutador("iva", E.vistaIva);
  if (E.vistaIva === "anio") return h + tablaAnual("IVA a cargo (a favor) de cada mes", d.iva.resultado, meses);
  return h + renglones(d.iva.filas, E.mes - 1) +
    `<p class="nota">Mismo cálculo que Análisis &gt; IVA de Synoxa al momento de sincronizar.</p>`;
}

function vistaIsr(d) {
  if (!d.isr) return `<div class="tarjeta">No se calculó el ISR: ${esc(d.isr_error || "sin datos")}</div>`;
  const meses = d.isr.meses;
  let h = selectorPeriodo(meses, E.vistaIsr === "mes") + conmutador("isr", E.vistaIsr);
  h += `<p class="nota" style="margin:0 0 8px">${esc(d.isr.regimen_nombre || d.isr.regimen)}</p>`;
  for (const a of d.isr.avisos || []) h += `<div class="aviso">${esc(a)}</div>`;
  if (E.vistaIsr === "anio") return h + tablaAnual("ISR a pagar de cada mes", d.isr.a_pagar, meses);
  return h + renglones(d.isr.filas, E.mes - 1) +
    `<p class="nota">Pagos provisionales acumulados con los Datos del ejercicio capturados en Synoxa.</p>`;
}

// ---- alertas
function vistaAlertas(d) {
  let h = selectorPeriodo(1, false);
  const al = d.alertas || [];
  if (!al.length) return h + `<div class="tarjeta vacio">Sin alertas en ${E.anio}.</div>`;
  const nombres = { alta: "Urgente", media: "Revisar", info: "Informativo" };
  for (const a of al) {
    h += `<details class="tarjeta alerta ${a.nivel}"><summary><span class="t">${esc(a.titulo)}
      <span class="cuantos">${a.n} ${a.n === 1 ? "caso" : "casos"}${a.total ? " · " + pesos(a.total) : ""}</span></span>
      <span class="chip ${a.nivel}">${nombres[a.nivel] || ""}</span></summary>
      ${a.detalle ? `<p class="det">${esc(a.detalle)}</p>` : ""}`;
    for (const f of a.filas || []) {
      h += `<div class="fila-alerta" ${f.u ? `data-uuid="${esc(f.u)}"` : ""}><div class="l1"><span>${esc(f.n || f.r || "")}</span>
        <span class="num">${f.tot !== undefined ? pesos(f.tot) : ""}</span></div>
        <div class="l2">${[f.f ? fecha(f.f) : "", f.fo, f.r, f.x].filter(Boolean).map(esc).join(" · ")}</div></div>`;
    }
    if (a.n > (a.filas || []).length) h += `<p class="nota">Se muestran ${(a.filas || []).length} de ${a.n}. El detalle completo está en Synoxa.</p>`;
    h += `</details>`;
  }
  return h;
}

// ---- Constancia y opinión
function vistaSat(emp) {
  const csf = emp.docs_sat?.csf, op = emp.docs_sat?.opinion;
  const neg = op && /negativ/i.test(op.resultado);
  let h = `<div class="tarjeta"><h3>Constancia de Situación Fiscal</h3>`;
  if (!csf) h += `<p class="nota">No se ha descargado. En Synoxa: pestaña Documentos SAT.</p>`;
  else {
    const activo = /activo/i.test(csf.resultado);
    h += `<p><span class="chip ${activo ? "ok" : "alta"}">${esc(csf.resultado)}</span></p>
      <div class="dato"><span>Descargada</span><span>${esc(fechaHora(csf.fecha))}</span></div>`;
    for (const p of (csf.detalle || "").split(" · ").filter(Boolean)) {
      const et = /^C\.P\./.test(p) ? "Código postal" : /r[ée]gimen/i.test(p) ? "Régimen" : "Domicilio";
      h += `<div class="dato"><span>${et}</span><span>${esc(p.replace(/^C\.P\.\s*/, ""))}</span></div>`;
    }
    h += botonesPdf(emp, "csf");
  }
  h += `</div><div class="tarjeta"><h3>Opinión de cumplimiento (32-D)</h3>`;
  if (!op) h += `<p class="nota">No se ha descargado. En Synoxa: pestaña Documentos SAT.</p>`;
  else {
    h += `<p><span class="chip ${neg ? "alta" : "ok"}">${esc(op.resultado)}</span></p>
      <div class="dato"><span>Descargada</span><span>${esc(fechaHora(op.fecha))}</span></div>
      ${op.detalle ? `<div class="dato"><span>Folio</span><span>${esc(op.detalle.replace(/^Folio\s*/, ""))}</span></div>` : ""}`;
    if (neg) h += `<div class="aviso" style="margin-top:10px">Opinión negativa: revisar obligaciones y créditos fiscales pendientes.</div>`;
    h += botonesPdf(emp, "opinion");
  }
  const hayPdf = emp.docs_sat?.csf?.pdf || emp.docs_sat?.opinion?.pdf;
  h += `</div><p class="nota">${hayPdf ? "Se muestra el PDF más reciente de cada documento. " : "Los PDF no se han subido "
    + "(en Synoxa: Herramientas > Synoxa Móvil > Opciones). "}Para descargar uno nuevo del SAT usa Synoxa en la PC.</p>`;
  return h;
}

// ---- buscar CFDI
// fila: [uuid, fecha, E/R, tipo, folio, rfc, nombre, total MXN, moneda, total original, método, estatus, f. cancelación, retención]
let filasCfdi = [];

async function vistaCfdi(emp) {
  filasCfdi = await cfdiAnio(E.rfc, E.anio);
  const fil = (id, val, txt, actual) => `<button data-filtro="${id}" data-valor="${val}" class="${actual === val ? "activa" : ""}">${txt}</button>`;
  let h = selectorPeriodo(1, false);
  h += `<div class="buscador">${ICONOS.lupa}<input class="texto" id="q-cfdi" type="search" autocomplete="off"
    placeholder="UUID, RFC, nombre o folio" value="${esc(E.busqueda)}"></div>
    <div class="filtros">${fil("sentido", "", "Todos", E.filtroSentido)}${fil("sentido", "E", "Emitidos", E.filtroSentido)}${fil("sentido", "R", "Recibidos", E.filtroSentido)}
    ${fil("estatus", "Cancelado", "Cancelados", E.filtroEstatus)}
    ${fil("tipo", "I", "Ingresos", E.filtroTipo)}${fil("tipo", "E", "Egresos", E.filtroTipo)}${fil("tipo", "P", "Pagos", E.filtroTipo)}${fil("tipo", "N", "Nómina", E.filtroTipo)}</div>
    <div id="res-cfdi"></div>`;
  setTimeout(pintarResultados, 0);
  return h;
}

function pintarResultados() {
  const cont = document.getElementById("res-cfdi");
  if (!cont) return;
  const q = norm(E.busqueda).trim();
  const palabras = q.split(/\s+/).filter(Boolean);
  const res = [];
  let total = 0, n = 0;
  for (let i = filasCfdi.length - 1; i >= 0; i--) {
    const f = filasCfdi[i];
    if (E.filtroSentido && f[2] !== E.filtroSentido) continue;
    if (E.filtroTipo && f[3] !== E.filtroTipo) continue;
    if (E.filtroEstatus && f[11] !== E.filtroEstatus) continue;
    if (palabras.length) {
      const texto = norm(`${f[0]} ${f[5]} ${f[6]} ${f[4]}`);
      if (!palabras.every((p) => texto.includes(p))) continue;
    }
    n++;
    if (f[11] !== "Cancelado") total += f[3] === "E" ? -f[7] : f[7];
    if (res.length < MAX_RESULTADOS) res.push(i);
  }
  let h = `<p class="nota" style="margin:0 0 8px">${n.toLocaleString("es-MX")} CFDI de ${filasCfdi.length.toLocaleString("es-MX")} en ${E.anio}
    ${n ? ` · Total vigentes ${pesos(Math.round(total * 100) / 100)}` : ""}${n > MAX_RESULTADOS ? ` · se muestran los ${MAX_RESULTADOS} más recientes` : ""}</p>`;
  if (!filasCfdi.length) h = `<div class="tarjeta vacio">No hay CFDI de ${E.anio} en Synoxa Móvil.</div>`;
  else if (!n) h += `<div class="tarjeta vacio">Sin resultados.</div>`;
  else {
    h += `<div class="renglones">`;
    for (const i of res) {
      const f = filasCfdi[i];
      const canc = f[11] === "Cancelado";
      h += `<button class="cfdi ${canc ? "cancelado" : ""}" data-fila="${i}"><div class="l1"><span class="n">${esc(f[6] || f[5])}</span>
        <span class="tot num">${pesos(f[3] === "E" ? -f[7] : f[7])}</span></div>
        <div class="l2"><span class="etq ${f[2]}">${f[2] === "E" ? "Emitido" : "Recibido"}</span>
        <span>${esc(TIPOS[f[3]] || f[3])}</span><span>${fecha(f[1])}</span>${f[4] ? `<span>${esc(f[4])}</span>` : ""}
        ${f[10] ? `<span>${esc(f[10])}</span>` : ""}${canc ? `<span class="etq canc">Cancelado</span>` : ""}</div></button>`;
    }
    h += `</div>`;
  }
  cont.innerHTML = h;
}

function detalleCfdi(f) {
  const emp = E.empresas[E.rfc];
  const re = f[2] === "E" ? emp.rfc : f[5], rr = f[2] === "E" ? f[5] : emp.rfc;
  const tt = (f[9] || 0).toFixed(6);
  const urlSat = `https://verificacfdi.facturaelectronica.sat.gob.mx/default.aspx?id=${encodeURIComponent(f[0])}` +
    `&re=${encodeURIComponent(re)}&rr=${encodeURIComponent(rr)}&tt=${tt}`;
  const datos = [
    ["Sentido", f[2] === "E" ? "Emitido" : "Recibido"], ["Tipo", TIPOS[f[3]] || f[3]], ["Fecha", fecha(f[1])],
    ["Serie-Folio", f[4]], [f[2] === "E" ? "Receptor" : "Emisor", `${f[6]} · ${f[5]}`], ["Método", f[10]],
    ["Total", f[8] && f[8] !== "MXN" ? `${dinero(f[9])} ${f[8]} (${pesos(f[7])})` : pesos(f[7])],
    ["Estatus", f[11]], ["Cancelación", fecha(f[12])], ["UUID", f[0]],
  ].filter(([, v]) => v);
  hoja(`<h3 style="margin:0 0 6px">${esc(f[6] || f[5])}</h3>` +
    datos.map(([k, v]) => `<div class="dato"><span>${esc(k)}</span><span class="num">${esc(v)}</span></div>`).join("") +
    `<div class="acciones"><button class="btn suave" data-copiar="${esc(f[0])}">Copiar UUID</button>
      <a class="btn suave" href="${esc(urlSat)}" target="_blank" rel="noopener">Verificar en el SAT</a></div>
     <p class="nota" style="margin-top:12px">El estatus es el que tenía Synoxa al sincronizar. El XML y el PDF se quedan en la PC.</p>`);
}

function hoja(contenido) {
  const v = document.createElement("div");
  v.className = "velo";
  v.innerHTML = `<div class="hoja" role="dialog"><div class="asa"></div>${contenido}</div>`;
  v.addEventListener("click", (ev) => { if (ev.target === v) v.remove(); });
  document.body.appendChild(v);
}

// ------------------------------------------------------------------ eventos (delegados)
document.addEventListener("click", async (ev) => {
  const t = ev.target.closest("[data-ir],[data-accion],[data-filtro],[data-fila],[data-vista],[data-copiar],[data-uuid],[data-copiar-enlace],[data-pdf]");
  if (!t) return;
  if (t.dataset.pdf) {
    const tipo = t.dataset.pdf, k = `${E.rfc}/${tipo}`;
    let p = PDFS[k];
    if (p === undefined) {
      toast("Cargando PDF ...");
      try { p = await cargarPdf(E.rfc, tipo); } catch (e) { toast(mensajeError(e)); return; }
    }
    if (!p) { toast("El PDF no está en Synoxa Móvil. Sincroniza desde Synoxa."); return; }
    const titulo = (tipo === "csf" ? "Constancia de Situación Fiscal " : "Opinión de cumplimiento ") + E.rfc;
    if (t.dataset.pdfAccion === "compartir") await compartirPdf(p, titulo); else abrirPdf(p);
    return;
  }
  if (t.dataset.copiarEnlace !== undefined) {
    try { await navigator.clipboard.writeText(t.dataset.copiarEnlace); toast("Enlace copiado"); }
    catch { prompt("Copia el enlace:", t.dataset.copiarEnlace); }
    return;
  }
  if (t.dataset.ir) { ev.preventDefault(); ir(t.dataset.ir); return; }
  if (t.dataset.copiar) {
    try { await navigator.clipboard.writeText(t.dataset.copiar); toast("UUID copiado"); } catch { toast(t.dataset.copiar); }
    return;
  }
  if (t.dataset.fila !== undefined) { detalleCfdi(filasCfdi[+t.dataset.fila]); return; }
  if (t.dataset.uuid) {
    E.busqueda = t.dataset.uuid; E.filtroSentido = ""; E.filtroTipo = ""; E.filtroEstatus = "";
    ir(`#/e/${encodeURIComponent(E.rfc)}/cfdi`); return;
  }
  if (t.dataset.vista) {
    const c = t.closest("[data-conm]").dataset.conm;
    if (c === "iva") E.vistaIva = t.dataset.vista; else E.vistaIsr = t.dataset.vista;
    pintarEmpresa(); return;
  }
  if (t.dataset.filtro) {
    const k = { sentido: "filtroSentido", tipo: "filtroTipo", estatus: "filtroEstatus" }[t.dataset.filtro];
    E[k] = E[k] === t.dataset.valor ? "" : t.dataset.valor;
    t.parentElement.querySelectorAll(`[data-filtro="${t.dataset.filtro}"]`).forEach((b) =>
      b.classList.toggle("activa", b.dataset.valor === E[k]));
    pintarResultados(); return;
  }
  const a = t.dataset.accion;
  if (a === "atras") { ir("#/"); }
  else if (a === "ocultar-instalar") { avisoInstalar = false; pintar(); }
  else if (a === "instalar" && eventoInstalar) {
    eventoInstalar.prompt();
    try { await eventoInstalar.userChoice; } catch {}
    eventoInstalar = null; avisoInstalar = false; pintar();
  }
  else if (a === "salir") {
    if (confirm("¿Cerrar sesión en este teléfono?")) { await signOut(auth); }
  } else if (a === "recargar") {
    raiz.querySelector("main")?.insertAdjacentHTML("afterbegin", `<div class="cargando"><div class="giro"></div>Actualizando ...</div>`);
    try { await cargarTodo(true); toast("Actualizado"); } catch (e) { toast(mensajeError(e)); }
    pintar();
  }
});

let primeraVez = true;
onAuthStateChanged(auth, async (u) => {
  if (primeraVez && codigoPendiente) {   // abierta desde el QR: entra con ese código
    primeraVez = false;
    const c = codigoPendiente; codigoPendiente = null;
    raiz.innerHTML = `<div class="cargando" style="padding-top:40vh"><div class="giro"></div>Vinculando ...</div>`;
    try {
      await entrarConCodigo(c);
      if (E.usuario?.uid !== auth.currentUser?.uid) { E.cargado = false; E.anios = {}; E.cfdi = {}; }
      E.usuario = auth.currentUser; E.rfc = null;
      return pintar();
    }
    catch (e) { E.usuario = auth.currentUser; if (!E.usuario) return pintarAcceso(mensajeCodigo(e)); }
  }
  primeraVez = false;
  if (E.usuario?.uid !== u?.uid) { E.cargado = false; E.rfc = null; E.anios = {}; E.cfdi = {}; }
  E.usuario = u;
  if (!u && location.hash) history.replaceState(null, "", location.pathname);
  pintar();
});
