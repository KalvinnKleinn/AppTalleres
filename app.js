(() => {
  'use strict';

  const STORAGE_KEY = 'brizuela_taller_v3';
  const LEGACY_V2_KEY = 'brizuela_taller_v2';
  const LEGACY_V1_KEY = 'brizuela';
  const SYNC_KEY = 'brizuela_sync_config_v1';
  const SESSION_KEY = 'brizuela_session_v1';
  const ACCOUNTS_KEY = 'brizuela_accounts_v1';

  const DEFAULT_SYNC_CONFIG = {
    url: 'https://apptalleres-6ed6e-default-rtdb.firebaseio.com',
    sala: 'brizuela-rg-taller',
    apiKey: '',
  };

  const DEFAULT_CANNED_JOBS = [
    { id: 'job-1', det: 'Service completo (aceite + filtros)', pre: 95000 },
    { id: 'job-2', det: 'Cambio de pastillas de freno', pre: 45000 },
    { id: 'job-3', det: 'Escaneo computarizado y diagnóstico', pre: 30000 },
    { id: 'job-4', det: 'Alineación y balanceo', pre: 38000 },
    { id: 'job-5', det: 'Kit distribución + mano de obra', pre: 185000 },
  ];

  const ESTADOS = {
    Espera: { label: 'EN ESPERA', cardClass: 'espera', badgeClass: 'b-espera', btnClass: 'btn-espera' },
    'Diagnóstico': { label: 'DIAGNÓSTICO', cardClass: 'diagnostico', badgeClass: 'b-diagnostico', btnClass: 'btn-diag' },
    'Reparación': { label: 'EN REPARACIÓN', cardClass: 'reparacion', badgeClass: 'b-reparacion', btnClass: 'btn-rep' },
    Listo: { label: 'LISTO', cardClass: 'listo', badgeClass: 'b-listo', btnClass: 'btn-listo' },
    Entregado: { label: 'ENTREGADO', cardClass: 'entregado', badgeClass: 'b-entregado', btnClass: 'btn-sec' },
  };

  let syncConfig = cargarSyncConfig();
  let currentSession = cargarSesion();
  let state = null;
  let filtroEstado = 'Todos';
  let textoBusqueda = '';
  let vistaKanban = false;
  let authMode = 'login';
  let eventSource = null;
  let portalEventSource = null;
  let toastTimer = null;
  let syncDebounceTimer = null;

  const channel = typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('brizuela_taller_sync')
    : null;

  // --- Utilidades generales ---
  function generarId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function fechaHoyLocal() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function formatearMoneda(valor) {
    return `$${Number(valor || 0).toLocaleString('es-AR')}`;
  }

  function normalizarTelefonoWA(tel) {
    let digits = String(tel || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('0')) digits = digits.slice(1);
    if (!digits.startsWith('54')) digits = `549${digits}`;
    return digits;
  }

  function slugificar(texto) {
    return String(texto || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'taller-demo';
  }

  async function hashPassword(password, salt) {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const data = new TextEncoder().encode(`${salt}:${password}`);
      const digest = await crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    return btoa(`${salt}:${password}`);
  }

  function mostrarToast(mensaje) {
    const el = document.getElementById('toast');
    el.textContent = mensaje;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3000);
  }

  function crearElemento(tag, opts = {}, children = []) {
    const el = document.createElement(tag);
    if (opts.className) el.className = opts.className;
    if (opts.text !== undefined) el.textContent = opts.text;
    if (opts.attrs) {
      Object.entries(opts.attrs).forEach(([k, v]) => el.setAttribute(k, v));
    }
    if (opts.onClick) el.addEventListener('click', opts.onClick);
    children.forEach((c) => {
      if (c) el.appendChild(c);
    });
    return el;
  }

  // --- Normalización y Estado ---
  function normalizarTurno(t) {
    return {
      id: t.id || generarId(),
      cliente: String(t.cliente || '').trim(),
      telefono: String(t.telefono || '').trim(),
      auto: String(t.auto || '').trim(),
      patente: String(t.patente || '').trim().toUpperCase(),
      fecha: String(t.fecha || ''),
      problema: String(t.problema || '').trim(),
      estado: ESTADOS[t.estado] ? t.estado : 'Espera',
      km: Number(t.km) || 0,
      proximoKm: Number(t.proximoKm) || 0,
      montoTotal: Math.max(0, Number(t.montoTotal) || 0),
      montoPagado: Math.max(0, Number(t.montoPagado) || 0),
      checklist: {
        luces: Boolean(t.checklist?.luces),
        cubiertas: Boolean(t.checklist?.cubiertas),
        auxilio: Boolean(t.checklist?.auxilio),
        scanner: Boolean(t.checklist?.scanner),
      },
      presupuestoItems: Array.isArray(t.presupuestoItems) ? t.presupuestoItems : [],
      updatedAt: Number(t.updatedAt) || 0,
    };
  }

  function normalizarEstadoApp(raw) {
    const turnosRaw = Array.isArray(raw?.turnos) ? raw.turnos : [];
    const itemsRaw = Array.isArray(raw?.presupuesto?.items) ? raw.presupuesto.items : [];
    const cannedRaw = Array.isArray(raw?.cannedJobs) && raw.cannedJobs.length ? raw.cannedJobs : DEFAULT_CANNED_JOBS;

    return {
      config: {
        nombreTaller: String(raw?.config?.nombreTaller || currentSession?.tallerNombre || 'Brizuela Competición'),
        waTaller: String(raw?.config?.waTaller || currentSession?.tallerWa || ''),
        dirTaller: String(raw?.config?.dirTaller || ''),
        modo: raw?.config?.modo === 'pro' ? 'pro' : 'simple',
        plan: raw?.config?.plan === 'pro' ? 'pro' : 'simple',
        suscripcionEstado: String(raw?.config?.suscripcionEstado || 'Prueba gratuita activa'),
        mpLink: String(raw?.config?.mpLink || ''),
      },
      turnos: turnosRaw.map(normalizarTurno),
      presupuesto: {
        cliente: String(raw?.presupuesto?.cliente || ''),
        vehiculo: String(raw?.presupuesto?.vehiculo || ''),
        telefono: String(raw?.presupuesto?.telefono || ''),
        turnoId: String(raw?.presupuesto?.turnoId || ''),
        items: itemsRaw.map((it) => ({
          id: it.id || generarId(),
          det: String(it.det || '').trim(),
          cant: Math.max(1, Number(it.cant) || 1),
          pre: Math.max(0, Number(it.pre) || 0),
        })),
      },
      cannedJobs: cannedRaw.map((j) => ({
        id: j.id || generarId(),
        det: String(j.det || '').trim(),
        pre: Math.max(0, Number(j.pre) || 0),
      })),
      updatedAt: Number(raw?.updatedAt) || 0,
    };
  }

  function getStorageKeyForSala() {
    return `${STORAGE_KEY}_${syncConfig.sala || DEFAULT_SYNC_CONFIG.sala}`;
  }

  function cargarEstadoInicial() {
    try {
      const key = getStorageKeyForSala();
      const saved = localStorage.getItem(key);
      if (saved) return normalizarEstadoApp(JSON.parse(saved));

      // Migración automática desde versiones previas si estamos en la sala principal
      if ((syncConfig.sala || DEFAULT_SYNC_CONFIG.sala) === DEFAULT_SYNC_CONFIG.sala) {
        const v2 = localStorage.getItem(LEGACY_V2_KEY);
        if (v2) {
          const migrated = normalizarEstadoApp(JSON.parse(v2));
          localStorage.setItem(key, JSON.stringify(migrated));
          return migrated;
        }
        const v1 = localStorage.getItem(LEGACY_V1_KEY);
        if (v1) {
          const arr = JSON.parse(v1);
          if (Array.isArray(arr)) {
            const migrated = normalizarEstadoApp({ turnos: arr });
            localStorage.setItem(key, JSON.stringify(migrated));
            return migrated;
          }
        }
      }
    } catch {
      // Ignorar storage corrupto
    }
    return normalizarEstadoApp({});
  }

  function cargarSyncConfig() {
    try {
      const raw = localStorage.getItem(SYNC_KEY);
      if (!raw) return { ...DEFAULT_SYNC_CONFIG };
      const parsed = JSON.parse(raw);
      if (parsed?.manualLocal) {
        return {
          url: '',
          sala: parsed.sala || DEFAULT_SYNC_CONFIG.sala,
          apiKey: parsed.apiKey || '',
          manualLocal: true,
        };
      }
      return {
        url: parsed?.url || DEFAULT_SYNC_CONFIG.url,
        sala: parsed?.sala || DEFAULT_SYNC_CONFIG.sala,
        apiKey: parsed?.apiKey || '',
      };
    } catch {
      return { ...DEFAULT_SYNC_CONFIG };
    }
  }

  function cargarSesion() {
    try {
      const raw = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function guardarSesion(session, remember) {
    currentSession = session;
    const json = JSON.stringify(session);
    if (remember) {
      localStorage.setItem(SESSION_KEY, json);
      sessionStorage.removeItem(SESSION_KEY);
    } else {
      sessionStorage.setItem(SESSION_KEY, json);
      localStorage.removeItem(SESSION_KEY);
    }
  }

  function cerrarSesion() {
    currentSession = null;
    localStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(SESSION_KEY);
    desconectarTiempoReal({ silencioso: true, resetConfig: false });
    document.getElementById('app-shell').classList.add('hidden');
    document.getElementById('auth-gate').classList.remove('hidden');
    mostrarToast('Sesión cerrada');
  }

  // --- Firebase Endpoints ---
  function getFirebaseBase() {
    return (syncConfig.url || '').trim().replace(/\/+$/, '');
  }

  function obtenerEndpointFirebase() {
    const base = getFirebaseBase();
    if (!base) return '';
    const sala = encodeURIComponent((syncConfig.sala || DEFAULT_SYNC_CONFIG.sala).trim() || DEFAULT_SYNC_CONFIG.sala);
    return `${base}/talleres/${sala}.json`;
  }

  function obtenerEndpointSeguimiento(sala, turnoId) {
    const base = getFirebaseBase() || DEFAULT_SYNC_CONFIG.url;
    return `${base}/seguimiento/${encodeURIComponent(sala)}/${encodeURIComponent(turnoId)}.json`;
  }

  function construirLinkSeguimiento(turnoId) {
    const url = new URL(window.location.href);
    url.search = '';
    url.searchParams.set('taller', syncConfig.sala || DEFAULT_SYNC_CONFIG.sala);
    url.searchParams.set('track', turnoId);
    return url.toString();
  }

  async function sincronizarSeguimientoPublico(turno) {
    const base = getFirebaseBase();
    if (!base || !turno?.id) return;
    const publico = {
      id: turno.id,
      tallerNombre: state.config.nombreTaller || 'Brizuela Competición',
      tallerWa: state.config.waTaller || '',
      tallerDir: state.config.dirTaller || '',
      cliente: turno.cliente,
      auto: turno.auto,
      patente: turno.patente,
      estado: turno.estado,
      problema: turno.problema,
      km: turno.km || 0,
      checklist: turno.checklist || {},
      montoTotal: turno.montoTotal || 0,
      montoPagado: turno.montoPagado || 0,
      presupuestoItems: Array.isArray(turno.presupuestoItems) ? turno.presupuestoItems : [],
      updatedAt: Date.now(),
    };
    try {
      await fetch(obtenerEndpointSeguimiento(syncConfig.sala || DEFAULT_SYNC_CONFIG.sala, turno.id), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(publico),
      });
    } catch {
      // Silencioso si no hay red
    }
  }

  // --- Autenticación (Firebase Auth REST opcional + Cuentas SHA-256 en Firebase/Local) ---
  function getCuentasLocales() {
    try {
      return JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || '{}');
    } catch {
      return {};
    }
  }

  async function autenticarUsuario({ mode, usuario, password, tallerNombre, tallerWa, remember }) {
    const userKey = slugificar(usuario);
    const base = getFirebaseBase();
    const apiKey = (syncConfig.apiKey || '').trim();

    if (apiKey && usuario.includes('@')) {
      const action = mode === 'register' ? 'signUp' : 'signInWithPassword';
      const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:${action}?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: usuario, password, returnSecureToken: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || 'Error de autenticación en Firebase');
      const sala = mode === 'register'
        ? (slugificar(tallerNombre) || `taller-${data.localId.slice(0, 6)}`)
        : (localStorage.getItem(`sala_uid_${data.localId}`) || DEFAULT_SYNC_CONFIG.sala);
      if (mode === 'register') localStorage.setItem(`sala_uid_${data.localId}`, sala);
      return {
        uid: data.localId,
        usuario,
        sala,
        tallerNombre: tallerNombre || 'Brizuela Competición',
        tallerWa: tallerWa || '',
        remember,
      };
    }

    const locales = getCuentasLocales();
    let cuentaRemota = null;
    if (base) {
      try {
        const res = await fetch(`${base}/cuentas/${encodeURIComponent(userKey)}.json`);
        if (res.ok) cuentaRemota = await res.json();
      } catch {
        // Fallback local si está offline
      }
    }

    const existente = cuentaRemota || locales[userKey];

    if (mode === 'register') {
      if (existente) throw new Error('Ese usuario ya existe. Probá iniciando sesión.');
      const salt = generarId().slice(0, 12);
      const passHash = await hashPassword(password, salt);
      // Si es la primera cuenta y el nombre incluye Brizuela o no hay otra cuenta, usa la sala principal para conservar datos
      const esPrimerTaller = Object.keys(locales).length === 0 && (!tallerNombre || tallerNombre.toLowerCase().includes('brizuela'));
      const sala = esPrimerTaller ? DEFAULT_SYNC_CONFIG.sala : `${slugificar(tallerNombre)}-${salt.slice(0, 4)}`;
      const nuevaCuenta = {
        userKey,
        usuario,
        salt,
        passHash,
        sala,
        tallerNombre: tallerNombre || 'Brizuela Competición',
        tallerWa: tallerWa || '',
        createdAt: Date.now(),
      };
      locales[userKey] = nuevaCuenta;
      localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(locales));
      if (base) {
        await fetch(`${base}/cuentas/${encodeURIComponent(userKey)}.json`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(nuevaCuenta),
        });
      }
      return {
        uid: userKey,
        usuario,
        sala,
        tallerNombre: nuevaCuenta.tallerNombre,
        tallerWa: nuevaCuenta.tallerWa,
        remember,
      };
    }

    if (!existente) throw new Error('Usuario no encontrado. Tocá "Crear cuenta" para registrarte.');
    const hashCheck = await hashPassword(password, existente.salt);
    if (hashCheck !== existente.passHash) throw new Error('Contraseña incorrecta.');

    locales[userKey] = existente;
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(locales));
    return {
      uid: userKey,
      usuario: existente.usuario,
      sala: existente.sala || DEFAULT_SYNC_CONFIG.sala,
      tallerNombre: existente.tallerNombre || 'Brizuela Competición',
      tallerWa: existente.tallerWa || '',
      remember,
    };
  }

  // --- Persistencia y Sync ---
  function guardarLocal() {
    state.updatedAt = Date.now();
    localStorage.setItem(getStorageKeyForSala(), JSON.stringify(state));
  }

  function persistirYSincronizar({ pushCloud = true, broadcast = true } = {}) {
    guardarLocal();
    if (broadcast && channel) {
      channel.postMessage({ type: 'state-update', sala: syncConfig.sala, state });
    }
    if (pushCloud && syncConfig.url) {
      clearTimeout(syncDebounceTimer);
      syncDebounceTimer = setTimeout(() => enviarANube(), 300);
    }
  }

  function actualizarEstadoSyncUI(estado, texto) {
    const dot = document.getElementById('sync-dot');
    dot.className = `dot ${estado}`;
    document.getElementById('sync-label').textContent = texto;
  }

  async function enviarANube() {
    const endpoint = obtenerEndpointFirebase();
    if (!endpoint) return;
    try {
      const res = await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch {
      actualizarEstadoSyncUI('error', 'Error de sync');
    }
  }

  async function descargarDeNube() {
    const endpoint = obtenerEndpointFirebase();
    if (!endpoint) return;
    try {
      const res = await fetch(endpoint);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data && (data.turnos || data.presupuesto || data.config)) {
        aplicarEstadoRemoto(data);
      } else if (state.turnos.length > 0) {
        await enviarANube();
      }
    } catch {
      actualizarEstadoSyncUI('error', 'Sin conexión');
    }
  }

  function aplicarEstadoRemoto(remoteRaw) {
    const remoto = normalizarEstadoApp(remoteRaw);
    const localVacio = state.turnos.length === 0 && state.presupuesto.items.length === 0;
    if (!localVacio && remoto.updatedAt <= state.updatedAt) return;
    state = remoto;
    localStorage.setItem(getStorageKeyForSala(), JSON.stringify(state));
    aplicarModoVersion();
    renderTodo();
  }

  function conectarTiempoReal() {
    desconectarTiempoReal({ silencioso: true, resetConfig: false });
    const endpoint = obtenerEndpointFirebase();
    if (!endpoint) {
      actualizarEstadoSyncUI('', 'Modo Local');
      return;
    }

    actualizarEstadoSyncUI('connecting', 'Conectando...');
    eventSource = new EventSource(endpoint);
    eventSource.onopen = () => actualizarEstadoSyncUI('online', 'En vivo (PC ↔ Celular)');

    const onEvent = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (!msg) return;
        if (msg.path === '/' && msg.data) {
          aplicarEstadoRemoto(msg.data);
        } else if (msg.path && msg.path !== '/') {
          descargarDeNube();
        } else if (msg.path === '/' && msg.data === null && state.turnos.length > 0) {
          enviarANube();
        }
      } catch {
        // Ignorar keep-alive
      }
    };

    eventSource.addEventListener('put', onEvent);
    eventSource.addEventListener('patch', onEvent);
    eventSource.onerror = () => actualizarEstadoSyncUI('error', 'Reconectando...');
  }

  function desconectarTiempoReal({ silencioso = false, resetConfig = true } = {}) {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (resetConfig) {
      syncConfig = {
        url: '',
        sala: syncConfig.sala || DEFAULT_SYNC_CONFIG.sala,
        apiKey: syncConfig.apiKey || '',
        manualLocal: true,
      };
      localStorage.setItem(SYNC_KEY, JSON.stringify(syncConfig));
      document.getElementById('fb-url').value = '';
      actualizarEstadoSyncUI('', 'Modo Local');
      if (!silencioso) mostrarToast('Modo local activado');
    }
  }

  // --- Alternador Versión Simple <-> Versión Pro ---
  function esModoPro() {
    return state?.config?.modo === 'pro';
  }

  function aplicarModoVersion() {
    const pro = esModoPro();
    document.querySelectorAll('.pro-only').forEach((el) => {
      el.classList.toggle('hidden', !pro);
    });

    const badge = document.getElementById('mode-badge');
    badge.textContent = pro ? 'PRO' : 'SIMPLE';
    badge.className = `mode-badge ${pro ? 'pro' : 'simple'}`;

    const btnToggle = document.getElementById('btn-toggle-version');
    const title = document.getElementById('footer-mode-title');
    const desc = document.getElementById('footer-mode-desc');

    if (pro) {
      title.textContent = 'Estás usando la Versión Pro';
      desc.textContent = 'Tablero Kanban, historial por patente, caja/señas, servicios frecuentes y seguimiento en vivo para clientes.';
      btnToggle.textContent = '✨ Cambiar a Versión Simple';
      btnToggle.classList.add('is-pro');
    } else {
      title.textContent = 'Estás usando la Versión Simple';
      desc.textContent = 'Vista ágil para cargar turnos, cambiar estados y mandar presupuestos por WhatsApp sin distracciones.';
      btnToggle.textContent = '⚡ Cambiar a Versión Pro';
      btnToggle.classList.remove('is-pro');
      vistaKanban = false;
    }

    const pantallaActual = ['turnos', 'nuevo', 'presu', 'historial', 'caja', 'sync'].find(
      (p) => !document.getElementById(`pantalla-${p}`).classList.contains('hidden')
    );
    if (!pro && (pantallaActual === 'historial' || pantallaActual === 'caja')) {
      mostrarPantalla('turnos');
    }
  }

  function alternarVersionSimplePro() {
    state.config.modo = esModoPro() ? 'simple' : 'pro';
    persistirYSincronizar();
    aplicarModoVersion();
    renderTodo();
    mostrarToast(esModoPro() ? '⚡ Versión Pro activada' : '✨ Versión Simple activada');
  }

  // --- Navegación ---
  function mostrarPantalla(nombre) {
    ['turnos', 'nuevo', 'presu', 'historial', 'caja', 'sync'].forEach((p) => {
      document.getElementById(`pantalla-${p}`).classList.toggle('hidden', p !== nombre);
      document.getElementById(`tab-${p}`)?.classList.toggle('active', p === nombre);
    });
    if (nombre === 'turnos') renderTurnos();
    if (nombre === 'presu') renderPresupuesto();
    if (nombre === 'historial') renderHistorialPatentes();
    if (nombre === 'caja') renderCaja();
    if (nombre === 'sync') cargarCamposAjustes();
  }

  // --- Turnos ---
  function limpiarFormularioTurno() {
    document.getElementById('edit-id').value = '';
    document.getElementById('form-titulo').textContent = '➕ Nuevo Ingreso al Taller';
    ['cliente', 'telefono', 'auto', 'patente', 'problema', 'km', 'proximo-km', 'monto-total', 'monto-pagado'].forEach((id) => {
      document.getElementById(id).value = '';
    });
    ['chk-luces', 'chk-cubiertas', 'chk-auxilio', 'chk-scanner'].forEach((id) => {
      document.getElementById(id).checked = false;
    });
    document.getElementById('fecha').value = fechaHoyLocal();
    document.getElementById('estado').value = 'Espera';
  }

  function editarTurno(id) {
    const t = state.turnos.find((x) => x.id === id);
    if (!t) return;
    document.getElementById('edit-id').value = t.id;
    document.getElementById('form-titulo').textContent = '✏️ Editar Orden de Trabajo';
    document.getElementById('cliente').value = t.cliente;
    document.getElementById('telefono').value = t.telefono;
    document.getElementById('auto').value = t.auto;
    document.getElementById('patente').value = t.patente;
    document.getElementById('fecha').value = t.fecha || fechaHoyLocal();
    document.getElementById('problema').value = t.problema;
    document.getElementById('estado').value = t.estado;
    document.getElementById('km').value = t.km || '';
    document.getElementById('proximo-km').value = t.proximoKm || '';
    document.getElementById('monto-total').value = t.montoTotal || '';
    document.getElementById('monto-pagado').value = t.montoPagado || '';
    document.getElementById('chk-luces').checked = Boolean(t.checklist?.luces);
    document.getElementById('chk-cubiertas').checked = Boolean(t.checklist?.cubiertas);
    document.getElementById('chk-auxilio').checked = Boolean(t.checklist?.auxilio);
    document.getElementById('chk-scanner').checked = Boolean(t.checklist?.scanner);
    mostrarPantalla('nuevo');
  }

  function guardarTurno() {
    const editId = document.getElementById('edit-id').value;
    const cliente = document.getElementById('cliente').value.trim();
    const auto = document.getElementById('auto').value.trim();
    const patente = document.getElementById('patente').value.trim().toUpperCase();

    if (!cliente || !auto || !patente) {
      mostrarToast('Completá cliente, vehículo y patente');
      return;
    }

    const previo = editId ? state.turnos.find((x) => x.id === editId) : null;
    const payload = normalizarTurno({
      ...(previo || {}),
      id: editId || generarId(),
      cliente,
      telefono: document.getElementById('telefono').value,
      auto,
      patente,
      fecha: document.getElementById('fecha').value || fechaHoyLocal(),
      problema: document.getElementById('problema').value,
      estado: document.getElementById('estado').value,
      km: document.getElementById('km').value,
      proximoKm: document.getElementById('proximo-km').value,
      montoTotal: document.getElementById('monto-total').value,
      montoPagado: document.getElementById('monto-pagado').value,
      checklist: {
        luces: document.getElementById('chk-luces').checked,
        cubiertas: document.getElementById('chk-cubiertas').checked,
        auxilio: document.getElementById('chk-auxilio').checked,
        scanner: document.getElementById('chk-scanner').checked,
      },
      updatedAt: Date.now(),
    });

    if (editId) {
      const idx = state.turnos.findIndex((x) => x.id === editId);
      if (idx !== -1) state.turnos[idx] = payload;
      mostrarToast('Orden actualizada');
    } else {
      state.turnos.unshift(payload);
      mostrarToast('Ingreso guardado');
    }

    persistirYSincronizar();
    sincronizarSeguimientoPublico(payload);
    limpiarFormularioTurno();
    mostrarPantalla('turnos');
  }

  function cambiarEstadoTurno(id, nuevoEstado) {
    const turno = state.turnos.find((x) => x.id === id);
    if (!turno || turno.estado === nuevoEstado) return;
    turno.estado = nuevoEstado;
    turno.updatedAt = Date.now();
    persistirYSincronizar();
    sincronizarSeguimientoPublico(turno);
    renderTodo();
    mostrarToast(`Estado: ${nuevoEstado}`);
  }

  function borrarTurno(id) {
    const turno = state.turnos.find((x) => x.id === id);
    if (!turno) return;
    if (!confirm(`¿Borrar la orden de ${turno.cliente} (${turno.patente})?`)) return;
    state.turnos = state.turnos.filter((x) => x.id !== id);
    persistirYSincronizar();
    renderTodo();
    mostrarToast('Orden eliminada');
  }

  function avisarClienteWhatsApp(turno) {
    const tel = normalizarTelefonoWA(turno.telefono);
    if (!tel) {
      mostrarToast('Cargale un teléfono al cliente para enviar WhatsApp');
      return;
    }
    sincronizarSeguimientoPublico(turno);
    const nombreTaller = state.config.nombreTaller || 'Brizuela Competición';
    const linkSeguimiento = esModoPro() ? `\n\nSeguí el estado en vivo acá:\n${construirLinkSeguimiento(turno.id)}` : '';
    const saldo = Math.max(0, (turno.montoTotal || 0) - (turno.montoPagado || 0));
    const infoSaldo = esModoPro() && turno.estado === 'Listo' && saldo > 0
      ? `\nSaldo pendiente: ${formatearMoneda(saldo)}.`
      : '';

    const mensajes = {
      Espera: `Hola ${turno.cliente}, te escribimos de *${nombreTaller}*. Registramos tu *${turno.auto}* (${turno.patente}) en espera.${linkSeguimiento}`,
      'Diagnóstico': `Hola ${turno.cliente}, desde *${nombreTaller}* estamos revisando tu *${turno.auto}* (${turno.patente}) para armar el presupuesto.${linkSeguimiento}`,
      'Reparación': `Hola ${turno.cliente}, ya estamos trabajando en tu *${turno.auto}* (${turno.patente}) en *${nombreTaller}*.${linkSeguimiento}`,
      Listo: `Hola ${turno.cliente}, ¡buenas noticias de *${nombreTaller}*! Tu *${turno.auto}* (${turno.patente}) ya está *listo para retirar*.${infoSaldo}${linkSeguimiento}`,
      Entregado: `Hola ${turno.cliente}, gracias por confiar en *${nombreTaller}* con tu *${turno.auto}* (${turno.patente}). ¡Cualquier consulta escribinos acá!`,
    };
    window.open(`https://wa.me/${tel}?text=${encodeURIComponent(mensajes[turno.estado] || mensajes.Espera)}`, '_blank', 'noopener');
  }

  function abrirPresupuestoDeTurno(turno) {
    state.presupuesto.turnoId = turno.id;
    state.presupuesto.cliente = turno.cliente;
    state.presupuesto.vehiculo = `${turno.auto} • ${turno.patente}`;
    state.presupuesto.telefono = turno.telefono;
    if (Array.isArray(turno.presupuestoItems) && turno.presupuestoItems.length) {
      state.presupuesto.items = turno.presupuestoItems.map((it) => ({ ...it }));
    }
    persistirYSincronizar();
    mostrarPantalla('presu');
  }

  function crearTarjetaTurno(d, compacta = false) {
    const cfg = ESTADOS[d.estado] || ESTADOS.Espera;
    const pro = esModoPro();
    const saldo = Math.max(0, (d.montoTotal || 0) - (d.montoPagado || 0));
    const chk = d.checklist || {};
    const chkCount = ['luces', 'cubiertas', 'auxilio', 'scanner'].filter((k) => chk[k]).length;

    const metaPro = pro
      ? crearElemento('div', { className: 'card-meta-pro' }, [
          d.km ? crearElemento('span', { className: 'mini-tag', text: `🛣️ ${Number(d.km).toLocaleString('es-AR')} km` }) : null,
          chkCount > 0 ? crearElemento('span', { className: 'mini-tag', text: `✓ ${chkCount}/4 check` }) : null,
          d.montoTotal > 0 ? crearElemento('span', { className: 'mini-tag', text: `💵 Total ${formatearMoneda(d.montoTotal)}` }) : null,
          saldo > 0
            ? crearElemento('span', { className: 'mini-tag debe', text: `Debe ${formatearMoneda(saldo)}` })
            : (d.montoTotal > 0 ? crearElemento('span', { className: 'mini-tag pago', text: 'Pagado ✅' }) : null),
        ])
      : null;

    const estadosRapidos = pro && !compacta
      ? [
          { key: 'Espera', label: 'Espera', cls: 'btn-espera' },
          { key: 'Diagnóstico', label: 'Revisar', cls: 'btn-diag' },
          { key: 'Reparación', label: 'Taller', cls: 'btn-rep' },
          { key: 'Listo', label: 'Listo ✅', cls: 'btn-listo' },
        ]
      : [
          { key: 'Espera', label: 'Espera', cls: 'btn-espera' },
          { key: 'Reparación', label: 'Reparación', cls: 'btn-rep' },
          { key: 'Listo', label: 'Listo ✅', cls: 'btn-listo' },
        ];

    const actionsGrid = crearElemento(
      'div',
      { className: 'card-actions', attrs: { style: `grid-template-columns: repeat(${estadosRapidos.length}, 1fr)` } },
      estadosRapidos.map((st) => crearElemento('button', {
        className: `btn-sm ${st.cls}`,
        text: st.label,
        attrs: { type: 'button' },
        onClick: () => cambiarEstadoTurno(d.id, st.key),
      }))
    );

    const toolsRow = crearElemento('div', { className: 'card-tools' }, [
      crearElemento('button', {
        className: 'btn-sm btn-wa',
        text: '📲 WhatsApp',
        attrs: { type: 'button' },
        onClick: () => avisarClienteWhatsApp(d),
      }),
      pro ? crearElemento('button', {
        className: 'btn-sm btn-sec',
        text: '🧾 Presu',
        attrs: { type: 'button', title: 'Armar presupuesto para este auto' },
        onClick: () => abrirPresupuestoDeTurno(d),
      }) : null,
      pro ? crearElemento('button', {
        className: 'btn-sm btn-sec',
        text: '🔗 Link',
        attrs: { type: 'button', title: 'Copiar link en vivo para el cliente' },
        onClick: async () => {
          await sincronizarSeguimientoPublico(d);
          const link = construirLinkSeguimiento(d.id);
          try {
            await navigator.clipboard.writeText(link);
            mostrarToast('Link de seguimiento copiado');
          } catch {
            window.open(link, '_blank', 'noopener');
          }
        },
      }) : null,
      pro && d.estado === 'Listo' ? crearElemento('button', {
        className: 'btn-sm btn-sec',
        text: '📦 Entregar',
        attrs: { type: 'button', title: 'Marcar como entregado' },
        onClick: () => cambiarEstadoTurno(d.id, 'Entregado'),
      }) : null,
      crearElemento('button', {
        className: 'btn-sm btn-sec',
        text: '✏️',
        attrs: { type: 'button', title: 'Editar orden' },
        onClick: () => editarTurno(d.id),
      }),
      crearElemento('button', {
        className: 'btn-sm btn-danger',
        text: '🗑️',
        attrs: { type: 'button', title: 'Eliminar orden' },
        onClick: () => borrarTurno(d.id),
      }),
    ]);

    const card = crearElemento('article', { className: `card ${cfg.cardClass}` }, [
      crearElemento('div', {}, [
        crearElemento('div', { className: 'card-header' }, [
          crearElemento('h3', { text: d.cliente }),
          crearElemento('span', { className: 'plate', text: d.patente }),
        ]),
        crearElemento('p', { text: `🚗 ${d.auto}` }),
        crearElemento('p', { text: `📞 ${d.telefono || 'Sin teléfono'}  |  📅 ${d.fecha || 'Sin fecha'}` }),
        crearElemento('p', { text: `🔧 ${d.problema || 'Sin descripción'}` }),
        metaPro,
      ]),
      crearElemento('span', { className: `badge ${cfg.badgeClass}`, text: cfg.label }),
      actionsGrid,
      toolsRow,
    ]);

    if (compacta) {
      card.draggable = true;
      card.addEventListener('dragstart', (ev) => {
        ev.dataTransfer.setData('text/plain', d.id);
      });
    }

    return card;
  }

  function renderTurnos() {
    const hoy = fechaHoyLocal();
    const mesActual = hoy.slice(0, 7);
    document.getElementById('totalHoy').textContent = state.turnos.filter((d) => d.fecha === hoy).length;
    document.getElementById('totalActivos').textContent = state.turnos.filter((d) => d.estado !== 'Listo' && d.estado !== 'Entregado').length;
    document.getElementById('totalListo').textContent = state.turnos.filter((d) => d.estado === 'Listo').length;

    const cobradoMes = state.turnos
      .filter((d) => (d.fecha || '').startsWith(mesActual))
      .reduce((acc, d) => acc + (d.montoPagado || 0), 0);
    document.getElementById('totalMes').textContent = formatearMoneda(cobradoMes);

    const q = textoBusqueda.toLowerCase();
    const filtrados = state.turnos.filter((d) => {
      const pasaEstado = filtroEstado === 'Todos' || d.estado === filtroEstado;
      const pasaTexto = !q ||
        d.cliente.toLowerCase().includes(q) ||
        d.auto.toLowerCase().includes(q) ||
        d.patente.toLowerCase().includes(q) ||
        d.problema.toLowerCase().includes(q);
      return pasaEstado && pasaTexto;
    });

    const lista = document.getElementById('lista');
    const kanban = document.getElementById('kanban-board');
    const vacio = document.getElementById('vacio');

    lista.innerHTML = '';
    kanban.innerHTML = '';
    vacio.classList.toggle('hidden', filtrados.length > 0);

    if (esModoPro() && vistaKanban) {
      lista.classList.add('hidden');
      kanban.classList.remove('hidden');
      ['Espera', 'Diagnóstico', 'Reparación', 'Listo'].forEach((est) => {
        const items = filtrados.filter((d) => d.estado === est);
        const col = crearElemento('div', { className: 'kanban-col' }, [
          crearElemento('div', { className: 'kanban-col-head' }, [
            crearElemento('span', { text: ESTADOS[est].label }),
            crearElemento('span', { className: 'mini-tag', text: String(items.length) }),
          ]),
          ...items.map((d) => crearTarjetaTurno(d, true)),
        ]);
        col.addEventListener('dragover', (ev) => {
          ev.preventDefault();
          col.classList.add('drag-over');
        });
        col.addEventListener('dragleave', () => col.classList.remove('drag-over'));
        col.addEventListener('drop', (ev) => {
          ev.preventDefault();
          col.classList.remove('drag-over');
          const id = ev.dataTransfer.getData('text/plain');
          if (id) cambiarEstadoTurno(id, est);
        });
        kanban.appendChild(col);
      });
    } else {
      kanban.classList.add('hidden');
      lista.classList.remove('hidden');
      filtrados.forEach((d) => lista.appendChild(crearTarjetaTurno(d, false)));
    }
  }

  // --- Presupuesto & Canned Jobs ---
  function renderCannedJobs() {
    const cont = document.getElementById('canned-chips');
    cont.innerHTML = '';
    state.cannedJobs.forEach((job) => {
      const wrap = crearElemento('div', { className: 'canned-chip-wrap' }, [
        crearElemento('button', {
          className: 'canned-chip',
          text: `+ ${job.det} (${formatearMoneda(job.pre)})`,
          attrs: { type: 'button' },
          onClick: () => {
            state.presupuesto.items.push({ id: generarId(), det: job.det, cant: 1, pre: job.pre });
            sincronizarPresupuestoATurnoVinculado();
            persistirYSincronizar();
            renderPresupuesto();
            mostrarToast(`Agregado: ${job.det}`);
          },
        }),
        crearElemento('button', {
          className: 'canned-del',
          text: '✕',
          attrs: { type: 'button', title: 'Quitar del catálogo' },
          onClick: () => {
            state.cannedJobs = state.cannedJobs.filter((j) => j.id !== job.id);
            persistirYSincronizar();
            renderCannedJobs();
          },
        }),
      ]);
      cont.appendChild(wrap);
    });
  }

  function sincronizarPresupuestoATurnoVinculado() {
    const turnoId = state.presupuesto.turnoId;
    if (!turnoId) return;
    const turno = state.turnos.find((t) => t.id === turnoId);
    if (!turno) return;
    const total = state.presupuesto.items.reduce((acc, it) => acc + it.cant * it.pre, 0);
    turno.montoTotal = total;
    turno.presupuestoItems = state.presupuesto.items.map((it) => ({ ...it }));
    turno.updatedAt = Date.now();
    sincronizarSeguimientoPublico(turno);
  }

  function agregarItemPresupuesto() {
    const det = document.getElementById('p-detalle').value.trim();
    const cant = Math.max(1, parseInt(document.getElementById('p-cant').value, 10) || 1);
    const pre = Math.max(0, parseFloat(document.getElementById('p-precio').value) || 0);
    if (!det) {
      mostrarToast('Escribí el detalle del trabajo o repuesto');
      return;
    }

    state.presupuesto.items.push({ id: generarId(), det, cant, pre });
    document.getElementById('p-detalle').value = '';
    document.getElementById('p-cant').value = '1';
    document.getElementById('p-precio').value = '';
    sincronizarPresupuestoATurnoVinculado();
    persistirYSincronizar();
    renderPresupuesto();
  }

  function renderSelectTurnosPresu() {
    const sel = document.getElementById('p-turno-id');
    const actual = state.presupuesto.turnoId || '';
    sel.innerHTML = '';
    sel.appendChild(crearElemento('option', { text: '— Sin vincular —', attrs: { value: '' } }));
    state.turnos.filter((t) => t.estado !== 'Entregado').forEach((t) => {
      sel.appendChild(crearElemento('option', {
        text: `${t.patente} • ${t.cliente} (${t.auto})`,
        attrs: { value: t.id },
      }));
    });
    sel.value = actual;
  }

  function generarTextoPresupuesto() {
    const { cliente, vehiculo, items, turnoId } = state.presupuesto;
    const total = items.reduce((acc, it) => acc + it.cant * it.pre, 0);
    const link = turnoId && esModoPro() ? `\n🔎 Seguilo y aprobalo en vivo acá:\n${construirLinkSeguimiento(turnoId)}` : '';
    const lineas = [
      `🏁 *${state.config.nombreTaller || 'BRIZUELA COMPETICIÓN'} - Presupuesto*`,
      cliente ? `👤 Cliente: ${cliente}` : '',
      vehiculo ? `🚗 Vehículo: ${vehiculo}` : '',
      '',
      ...items.map((it) => `• ${it.cant}x ${it.det}: ${formatearMoneda(it.cant * it.pre)}`),
      '',
      `*TOTAL ESTIMADO: ${formatearMoneda(total)}*`,
      link,
    ].filter((l, idx, arr) => !(l === '' && arr[idx - 1] === ''));
    return lineas.join('\n');
  }

  function renderPresupuesto() {
    document.getElementById('p-cliente').value = state.presupuesto.cliente || '';
    document.getElementById('p-vehiculo').value = state.presupuesto.vehiculo || '';
    document.getElementById('p-telefono').value = state.presupuesto.telefono || '';
    renderSelectTurnosPresu();
    renderCannedJobs();

    const cont = document.getElementById('listaPresu');
    cont.innerHTML = '';
    let total = 0;

    state.presupuesto.items.forEach((it) => {
      const subtotal = it.cant * it.pre;
      total += subtotal;
      cont.appendChild(crearElemento('div', { className: 'presu-item' }, [
        crearElemento('div', { className: 'presu-item-info' }, [
          crearElemento('span', { text: `${it.cant}x ${it.det}` }),
          crearElemento('small', { text: `Unitario: ${formatearMoneda(it.pre)}` }),
        ]),
        crearElemento('div', { className: 'presu-item-right' }, [
          crearElemento('b', { text: formatearMoneda(subtotal) }),
          crearElemento('button', {
            className: 'btn-sm btn-danger',
            text: '✕',
            attrs: { type: 'button', title: 'Quitar ítem' },
            onClick: () => {
              state.presupuesto.items = state.presupuesto.items.filter((x) => x.id !== it.id);
              sincronizarPresupuestoATurnoVinculado();
              persistirYSincronizar();
              renderPresupuesto();
            },
          }),
        ]),
      ]));
    });

    document.getElementById('totalPresu').textContent = formatearMoneda(total);
    prepararHojaImpresion(total);
  }

  function prepararHojaImpresion(total) {
    const sheet = document.getElementById('print-sheet');
    if (!sheet) return;
    sheet.innerHTML = '';
    const { cliente, vehiculo, items } = state.presupuesto;
    const rows = items.map((it) => crearElemento('tr', {}, [
      crearElemento('td', { text: String(it.cant) }),
      crearElemento('td', { text: it.det }),
      crearElemento('td', { text: formatearMoneda(it.pre) }),
      crearElemento('td', { text: formatearMoneda(it.cant * it.pre) }),
    ]));

    sheet.appendChild(crearElemento('div', { className: 'print-header' }, [
      crearElemento('div', {}, [
        crearElemento('h2', { text: state.config.nombreTaller || 'Brizuela Competición', attrs: { style: 'margin:0' } }),
        state.config.dirTaller ? crearElemento('p', { text: state.config.dirTaller, attrs: { style: 'margin:4px 0 0;font-size:12px' } }) : null,
        state.config.waTaller ? crearElemento('p', { text: `WhatsApp: ${state.config.waTaller}`, attrs: { style: 'margin:2px 0 0;font-size:12px' } }) : null,
      ]),
      crearElemento('div', { attrs: { style: 'text-align:right;font-size:12px' } }, [
        crearElemento('strong', { text: 'PRESUPUESTO' }),
        crearElemento('p', { text: `Fecha: ${fechaHoyLocal()}`, attrs: { style: 'margin:4px 0 0' } }),
      ]),
    ]));
    sheet.appendChild(crearElemento('p', { text: `Cliente: ${cliente || '-'}   |   Vehículo: ${vehiculo || '-'}` }));
    sheet.appendChild(crearElemento('table', { className: 'print-table' }, [
      crearElemento('thead', {}, [
        crearElemento('tr', {}, [
          crearElemento('th', { text: 'Cant.' }),
          crearElemento('th', { text: 'Detalle' }),
          crearElemento('th', { text: 'Unitario' }),
          crearElemento('th', { text: 'Subtotal' }),
        ]),
      ]),
      crearElemento('tbody', {}, rows),
    ]));
    sheet.appendChild(crearElemento('div', { className: 'print-total', text: `TOTAL ESTIMADO: ${formatearMoneda(total)}` }));
  }

  // --- Historial por Patente (Pro) ---
  function renderHistorialPatentes() {
    const q = (document.getElementById('buscador-patente').value || '').trim().toUpperCase();
    const cont = document.getElementById('resultado-patentes');
    cont.innerHTML = '';

    const grupos = new Map();
    state.turnos.forEach((t) => {
      if (q && !t.patente.includes(q) && !t.cliente.toUpperCase().includes(q)) return;
      if (!grupos.has(t.patente)) grupos.set(t.patente, []);
      grupos.get(t.patente).push(t);
    });

    if (!grupos.size) {
      cont.appendChild(crearElemento('p', { className: 'empty-state', text: 'No hay registros para esa patente todavía.' }));
      return;
    }

    grupos.forEach((visitas, patente) => {
      const ultima = visitas[0];
      const detalle = visitas.map((v) => `${v.fecha || 's/f'}: ${v.problema || v.estado}${v.km ? ` (${v.km} km)` : ''}`).join(' • ');
      cont.appendChild(crearElemento('div', { className: 'history-item' }, [
        crearElemento('div', { className: 'presu-item-info' }, [
          crearElemento('strong', { text: `${patente} — ${ultima.auto} (${ultima.cliente})` }),
          crearElemento('small', { text: `${visitas.length} visita(s) | ${detalle}` }),
          ultima.proximoKm
            ? crearElemento('small', { text: `🔔 Próximo service sugerido: ${Number(ultima.proximoKm).toLocaleString('es-AR')} km` })
            : null,
        ]),
        crearElemento('button', {
          className: 'btn-sm btn-wa',
          text: '📲 Recordar',
          attrs: { type: 'button' },
          onClick: () => {
            const tel = normalizarTelefonoWA(ultima.telefono);
            if (!tel) {
              mostrarToast('Sin teléfono cargado');
              return;
            }
            const msg = `Hola ${ultima.cliente}, te escribimos de *${state.config.nombreTaller}* para recordarte el control/service de tu *${ultima.auto}* (${patente}). ¿Querés reservar turno?`;
            window.open(`https://wa.me/${tel}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
          },
        }),
      ]));
    });
  }

  // --- Caja y Rentabilidad (Pro) ---
  function getTurnosCajaFiltrados() {
    const mes = (document.getElementById('caja-mes')?.value || '').trim();
    return mes ? state.turnos.filter((t) => (t.fecha || '').startsWith(mes)) : state.turnos;
  }

  function exportarCajaCSV() {
    const lista = getTurnosCajaFiltrados();
    if (!lista.length) {
      mostrarToast('No hay registros para exportar');
      return;
    }
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const encabezados = ['Fecha', 'Cliente', 'Patente', 'Vehiculo', 'Estado', 'Total', 'Cobrado', 'Saldo'];
    const filas = lista.map((t) => {
      const debe = Math.max(0, (t.montoTotal || 0) - (t.montoPagado || 0));
      return [t.fecha, t.cliente, t.patente, t.auto, t.estado, t.montoTotal || 0, t.montoPagado || 0, debe].map(esc).join(',');
    });
    const csv = `\uFEFF${[encabezados.join(','), ...filas].join('\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `caja-taller-${document.getElementById('caja-mes')?.value || fechaHoyLocal()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    mostrarToast('Planilla CSV descargada');
  }

  function renderCaja() {
    let presupuestado = 0;
    let cobrado = 0;
    const conSaldo = [];
    const listaCaja = getTurnosCajaFiltrados();

    listaCaja.forEach((t) => {
      presupuestado += t.montoTotal || 0;
      cobrado += t.montoPagado || 0;
      const debe = Math.max(0, (t.montoTotal || 0) - (t.montoPagado || 0));
      if (debe > 0) conSaldo.push({ turno: t, debe });
    });

    const conMonto = listaCaja.filter((t) => t.montoTotal > 0);
    const ticket = conMonto.length ? Math.round(presupuestado / conMonto.length) : 0;

    document.getElementById('caja-presupuestado').textContent = formatearMoneda(presupuestado);
    document.getElementById('caja-cobrado').textContent = formatearMoneda(cobrado);
    document.getElementById('caja-pendiente').textContent = formatearMoneda(Math.max(0, presupuestado - cobrado));
    document.getElementById('caja-ticket').textContent = formatearMoneda(ticket);

    const cont = document.getElementById('lista-pendientes');
    cont.innerHTML = '';
    if (!conSaldo.length) {
      cont.appendChild(crearElemento('p', { className: 'empty-state', text: '¡Excelente! No tenés saldos pendientes por cobrar en este período.' }));
      return;
    }

    conSaldo.forEach(({ turno, debe }) => {
      cont.appendChild(crearElemento('div', { className: 'history-item' }, [
        crearElemento('div', { className: 'presu-item-info' }, [
          crearElemento('strong', { text: `${turno.cliente} • ${turno.patente}` }),
          crearElemento('small', { text: `Total ${formatearMoneda(turno.montoTotal)} | Seña ${formatearMoneda(turno.montoPagado)} | Debe ${formatearMoneda(debe)}` }),
        ]),
        crearElemento('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' }, [
          crearElemento('button', {
            className: 'btn-sm btn-sec',
            text: '+ Abono',
            attrs: { type: 'button' },
            onClick: () => {
              const ingreso = prompt(`¿Cuánto abonó ${turno.cliente}? (Saldo actual: ${formatearMoneda(debe)})`);
              if (ingreso === null) return;
              const monto = parseFloat(ingreso);
              if (!Number.isFinite(monto) || monto <= 0) {
                mostrarToast('Ingresá un monto válido');
                return;
              }
              turno.montoPagado = Math.min(turno.montoTotal, (turno.montoPagado || 0) + monto);
              turno.updatedAt = Date.now();
              persistirYSincronizar();
              sincronizarSeguimientoPublico(turno);
              renderTodo();
              mostrarToast('Abono registrado');
            },
          }),
          crearElemento('button', {
            className: 'btn-sm btn-listo',
            text: '💰 Cobrar todo',
            attrs: { type: 'button' },
            onClick: () => {
              turno.montoPagado = turno.montoTotal;
              turno.updatedAt = Date.now();
              persistirYSincronizar();
              sincronizarSeguimientoPublico(turno);
              renderTodo();
              mostrarToast('Pago completo registrado');
            },
          }),
        ]),
      ]));
    });
  }

  // --- Ajustes y Suscripción ---
  function cargarCamposAjustes() {
    document.getElementById('cfg-nombre-taller').value = state.config.nombreTaller || '';
    document.getElementById('cfg-wa-taller').value = state.config.waTaller || '';
    document.getElementById('cfg-dir-taller').value = state.config.dirTaller || '';
    document.getElementById('cfg-plan').value = state.config.plan || 'simple';
    document.getElementById('cfg-mp-link').value = state.config.mpLink || '';
    document.getElementById('sub-estado-texto').textContent = state.config.suscripcionEstado || 'Prueba gratuita activa';
    document.getElementById('fb-url').value = syncConfig.url || '';
    document.getElementById('fb-sala').value = syncConfig.sala || DEFAULT_SYNC_CONFIG.sala;
    document.getElementById('fb-apikey').value = syncConfig.apiKey || '';
  }

  function actualizarEncabezado() {
    const nombre = state.config.nombreTaller || 'Brizuela Competición';
    document.getElementById('header-taller-nombre').textContent = `🏁 ${nombre.toUpperCase()}`;
    document.getElementById('current-user-label').textContent = currentSession?.usuario || 'Admin';
    document.getElementById('sub-chip-label').textContent = state.config.plan === 'pro' ? 'Plan Pro' : 'Plan Simple';
  }

  function abrirCheckoutMercadoPago(planSolicitado) {
    const link = (state.config.mpLink || '').trim();
    if (!link) {
      mostrarToast('Pegá primero tu link de Suscripción Mercado Pago en Ajustes');
      mostrarPantalla('sync');
      return;
    }
    const url = new URL(link);
    url.searchParams.set('external_reference', `${syncConfig.sala}:${planSolicitado}`);
    window.open(url.toString(), '_blank', 'noopener');
  }

  function renderTodo() {
    actualizarEncabezado();
    renderTurnos();
    renderPresupuesto();
    if (!document.getElementById('pantalla-historial').classList.contains('hidden')) renderHistorialPatentes();
    if (!document.getElementById('pantalla-caja').classList.contains('hidden')) renderCaja();
  }

  // --- Portal Público del Cliente (?track=...) ---
  function iniciarPortalCliente(sala, trackId) {
    document.getElementById('client-portal').classList.remove('hidden');
    const endpoint = obtenerEndpointSeguimiento(sala, trackId);

    const pintarPortal = (data) => {
      document.getElementById('portal-loading').classList.add('hidden');
      if (!data) {
        document.getElementById('portal-content').classList.add('hidden');
        document.getElementById('portal-not-found').classList.remove('hidden');
        return;
      }

      document.getElementById('portal-not-found').classList.add('hidden');
      document.getElementById('portal-content').classList.remove('hidden');

      document.getElementById('portal-taller-nombre').textContent = `🏁 ${data.tallerNombre || 'Brizuela Competición'}`;
      document.getElementById('portal-auto').textContent = data.auto || 'Vehículo';
      document.getElementById('portal-cliente').textContent = `Cliente: ${data.cliente || '-'}`;
      document.getElementById('portal-patente').textContent = data.patente || '---';
      document.getElementById('portal-problema').textContent = data.problema || 'Revisión general en curso.';
      document.getElementById('portal-km').textContent = data.km ? `Kilometraje registrado: ${Number(data.km).toLocaleString('es-AR')} km` : '';

      const chkBox = document.getElementById('portal-checklist');
      const labelsChk = [
        ['luces', '💡 Luces OK'],
        ['cubiertas', '🛞 Cubiertas OK'],
        ['auxilio', '🧰 Auxilio'],
        ['scanner', '💻 Escaneo'],
      ];
      chkBox.innerHTML = '';
      labelsChk.forEach(([k, txt]) => {
        if (data.checklist?.[k]) chkBox.appendChild(crearElemento('span', { className: 'mini-tag', text: txt }));
      });
      chkBox.classList.toggle('hidden', chkBox.children.length === 0);

      const dirEl = document.getElementById('portal-taller-dir');
      dirEl.textContent = data.tallerDir ? `📍 ${data.tallerDir}` : '';
      dirEl.classList.toggle('hidden', !data.tallerDir);

      const ordenSteps = ['Espera', 'Diagnóstico', 'Reparación', 'Listo'];
      const idxActual = data.estado === 'Entregado' ? 3 : Math.max(0, ordenSteps.indexOf(data.estado));
      document.querySelectorAll('#portal-steps .step').forEach((el, idx) => {
        el.classList.toggle('done', idx < idxActual);
        el.classList.toggle('active', idx === idxActual);
      });

      const presuBox = document.getElementById('portal-presu-box');
      const items = Array.isArray(data.presupuestoItems) ? data.presupuestoItems : [];
      if (items.length > 0 || data.montoTotal > 0) {
        presuBox.classList.remove('hidden');
        const cont = document.getElementById('portal-presu-items');
        cont.innerHTML = '';
        items.forEach((it) => {
          cont.appendChild(crearElemento('div', { className: 'presu-item' }, [
            crearElemento('span', { text: `${it.cant}x ${it.det}` }),
            crearElemento('b', { text: formatearMoneda(it.cant * it.pre) }),
          ]));
        });
        document.getElementById('portal-presu-total').textContent = formatearMoneda(data.montoTotal || 0);
        const saldoEl = document.getElementById('portal-saldo-row');
        const saldo = Math.max(0, (data.montoTotal || 0) - (data.montoPagado || 0));
        if (data.montoPagado > 0 || saldo > 0) {
          saldoEl.textContent = `Seña abonada: ${formatearMoneda(data.montoPagado || 0)}  |  Saldo restante: ${formatearMoneda(saldo)}`;
          saldoEl.classList.remove('hidden');
        } else {
          saldoEl.classList.add('hidden');
        }
      } else {
        presuBox.classList.add('hidden');
      }

      const waTaller = normalizarTelefonoWA(data.tallerWa);
      const abrirWaTaller = (mensaje) => {
        const encoded = encodeURIComponent(mensaje);
        const url = waTaller ? `https://wa.me/${waTaller}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
        window.open(url, '_blank', 'noopener');
      };

      document.getElementById('btn-portal-aprobar').onclick = () => {
        abrirWaTaller(`Hola! Soy ${data.cliente}. Aprobo el presupuesto de mi *${data.auto}* (${data.patente}) por ${formatearMoneda(data.montoTotal || 0)}. ¡Gracias!`);
      };
      document.getElementById('btn-portal-consultar').onclick = () => {
        abrirWaTaller(`Hola! Soy ${data.cliente}, consulto por el estado de mi *${data.auto}* (${data.patente}).`);
      };
    };

    portalEventSource = new EventSource(endpoint);
    portalEventSource.addEventListener('put', (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg?.path === '/') pintarPortal(msg.data);
      } catch {
        // Ignorar keep-alive
      }
    });
    portalEventSource.onerror = async () => {
      try {
        const res = await fetch(endpoint);
        pintarPortal(await res.json());
      } catch {
        // Reintentará solo
      }
    };
  }

  // --- Inicialización de App tras Login ---
  function entrarAlSistema(session) {
    if (session?.sala) {
      syncConfig.sala = session.sala;
      localStorage.setItem(SYNC_KEY, JSON.stringify(syncConfig));
    }
    state = cargarEstadoInicial();
    if (session?.tallerNombre && state.turnos.length === 0 && !state.updatedAt) {
      state.config.nombreTaller = session.tallerNombre;
      state.config.waTaller = session.tallerWa || '';
    }

    // Detectar regreso desde checkout de Mercado Pago
    const params = new URLSearchParams(window.location.search);
    if (params.get('mp_status') === 'approved' || params.get('preapproval_id')) {
      state.config.plan = 'pro';
      state.config.modo = 'pro';
      state.config.suscripcionEstado = 'Suscripción Pro activa (Mercado Pago)';
      persistirYSincronizar();
      mostrarToast('🎉 ¡Suscripción mensual activada!');
    }

    document.getElementById('auth-gate').classList.add('hidden');
    document.getElementById('app-shell').classList.remove('hidden');

    limpiarFormularioTurno();
    aplicarModoVersion();
    renderTodo();
    if (syncConfig.url) conectarTiempoReal();
  }

  // --- Eventos globales ---
  function initEventos() {
    // Auth Tabs & Form
    document.querySelectorAll('.auth-tabs button').forEach((btn) => {
      btn.addEventListener('click', () => {
        authMode = btn.dataset.authMode;
        document.querySelectorAll('.auth-tabs button').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.auth-register-only').forEach((el) => el.classList.toggle('hidden', authMode !== 'register'));
        document.getElementById('auth-submit').textContent = authMode === 'register' ? 'Crear cuenta y entrar →' : 'Ingresar al Taller →';
        document.getElementById('auth-error').classList.add('hidden');
      });
    });

    document.getElementById('btn-toggle-pass').addEventListener('click', () => {
      const inp = document.getElementById('auth-pass');
      inp.type = inp.type === 'password' ? 'text' : 'password';
    });

    document.getElementById('auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('auth-error');
      errBox.classList.add('hidden');
      const usuario = document.getElementById('auth-user').value.trim();
      const password = document.getElementById('auth-pass').value;
      const tallerNombre = document.getElementById('auth-taller').value.trim();
      const tallerWa = document.getElementById('auth-wa').value.trim();
      const remember = document.getElementById('auth-remember').checked;

      if (!usuario || password.length < 4) {
        errBox.textContent = 'Ingresá un usuario válido y una contraseña de al menos 4 caracteres.';
        errBox.classList.remove('hidden');
        return;
      }

      try {
        const session = await autenticarUsuario({ mode: authMode, usuario, password, tallerNombre, tallerWa, remember });
        guardarSesion(session, remember);
        entrarAlSistema(session);
      } catch (err) {
        errBox.textContent = err.message || 'No se pudo iniciar sesión.';
        errBox.classList.remove('hidden');
      }
    });

    document.getElementById('btn-logout').addEventListener('click', cerrarSesion);

    // Navegación
    document.querySelectorAll('.nav-tabs button[data-screen]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.screen === 'nuevo') limpiarFormularioTurno();
        mostrarPantalla(btn.dataset.screen);
      });
    });

    // Filtros & Kanban
    document.getElementById('buscador').addEventListener('input', (e) => {
      textoBusqueda = e.target.value.trim();
      renderTurnos();
    });

    document.getElementById('filtros-estado').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-filter]');
      if (!btn) return;
      filtroEstado = btn.dataset.filter;
      document.querySelectorAll('#filtros-estado .pill').forEach((p) => p.classList.toggle('active', p === btn));
      renderTurnos();
    });

    document.getElementById('btn-toggle-kanban').addEventListener('click', () => {
      vistaKanban = !vistaKanban;
      document.getElementById('btn-toggle-kanban').textContent = vistaKanban ? '📋 Vista Tarjetas' : '📊 Vista Tablero';
      renderTurnos();
    });

    // Formulario Turno
    document.getElementById('btn-guardar').addEventListener('click', guardarTurno);
    document.getElementById('btn-cancelar-turno').addEventListener('click', () => {
      limpiarFormularioTurno();
      mostrarPantalla('turnos');
    });

    // Presupuesto
    document.getElementById('p-cliente').addEventListener('input', (e) => {
      state.presupuesto.cliente = e.target.value;
      persistirYSincronizar();
    });
    document.getElementById('p-vehiculo').addEventListener('input', (e) => {
      state.presupuesto.vehiculo = e.target.value;
      persistirYSincronizar();
    });
    document.getElementById('p-telefono').addEventListener('input', (e) => {
      state.presupuesto.telefono = e.target.value;
      persistirYSincronizar();
    });
    document.getElementById('p-turno-id').addEventListener('change', (e) => {
      state.presupuesto.turnoId = e.target.value;
      const turno = state.turnos.find((t) => t.id === e.target.value);
      if (turno) {
        state.presupuesto.cliente = turno.cliente;
        state.presupuesto.vehiculo = `${turno.auto} • ${turno.patente}`;
        state.presupuesto.telefono = turno.telefono;
        if (state.presupuesto.items.length === 0 && Array.isArray(turno.presupuestoItems) && turno.presupuestoItems.length) {
          state.presupuesto.items = turno.presupuestoItems.map((it) => ({ ...it }));
        }
      }
      if (state.presupuesto.items.length > 0) sincronizarPresupuestoATurnoVinculado();
      persistirYSincronizar();
      renderPresupuesto();
    });

    document.getElementById('btn-agregar-presu').addEventListener('click', agregarItemPresupuesto);
    document.getElementById('btn-add-canned').addEventListener('click', () => {
      const det = document.getElementById('p-detalle').value.trim();
      const pre = Math.max(0, parseFloat(document.getElementById('p-precio').value) || 0);
      if (!det || pre <= 0) {
        mostrarToast('Completá trabajo y precio unitario para guardarlo en el catálogo');
        return;
      }
      state.cannedJobs.push({ id: generarId(), det, pre });
      persistirYSincronizar();
      renderCannedJobs();
      mostrarToast('Servicio agregado al catálogo rápido');
    });

    document.getElementById('btn-wa-presu').addEventListener('click', () => {
      if (!state.presupuesto.items.length) {
        mostrarToast('Agregá al menos un ítem al presupuesto');
        return;
      }
      const tel = normalizarTelefonoWA(state.presupuesto.telefono);
      const texto = encodeURIComponent(generarTextoPresupuesto());
      window.open(tel ? `https://wa.me/${tel}?text=${texto}` : `https://wa.me/?text=${texto}`, '_blank', 'noopener');
    });

    document.getElementById('btn-copiar-presu').addEventListener('click', async () => {
      if (!state.presupuesto.items.length) return;
      try {
        await navigator.clipboard.writeText(generarTextoPresupuesto());
        mostrarToast('Presupuesto copiado');
      } catch {
        mostrarToast('No se pudo copiar');
      }
    });

    document.getElementById('btn-imprimir-presu').addEventListener('click', () => window.print());
    document.getElementById('btn-limpiar-presu').addEventListener('click', () => {
      if (!state.presupuesto.items.length) return;
      if (!confirm('¿Limpiar el presupuesto actual?')) return;
      state.presupuesto = { cliente: '', vehiculo: '', telefono: '', turnoId: '', items: [] };
      persistirYSincronizar();
      renderPresupuesto();
    });

    // Historial Patentes & Caja
    document.getElementById('buscador-patente').addEventListener('input', renderHistorialPatentes);
    document.getElementById('caja-mes').addEventListener('change', renderCaja);
    document.getElementById('btn-exportar-csv').addEventListener('click', exportarCajaCSV);

    // Ajustes Taller & Seguridad & MP & Sync
    document.getElementById('btn-guardar-taller-cfg').addEventListener('click', () => {
      state.config.nombreTaller = document.getElementById('cfg-nombre-taller').value.trim() || 'Brizuela Competición';
      state.config.waTaller = document.getElementById('cfg-wa-taller').value.trim();
      state.config.dirTaller = document.getElementById('cfg-dir-taller').value.trim();
      persistirYSincronizar();
      actualizarEncabezado();
      mostrarToast('Datos del taller guardados');
    });

    document.getElementById('btn-cambiar-pwd').addEventListener('click', async () => {
      const actual = document.getElementById('pwd-actual').value;
      const nueva = document.getElementById('pwd-nueva').value;
      if (!actual || nueva.length < 4) {
        mostrarToast('Ingresá tu contraseña actual y una nueva de al menos 4 caracteres');
        return;
      }
      const locales = getCuentasLocales();
      const userKey = currentSession?.uid;
      const cuenta = locales[userKey];
      if (!cuenta) {
        mostrarToast('Cambio de clave disponible solo para cuentas locales/estándar');
        return;
      }
      const check = await hashPassword(actual, cuenta.salt);
      if (check !== cuenta.passHash) {
        mostrarToast('La contraseña actual no coincide');
        return;
      }
      cuenta.passHash = await hashPassword(nueva, cuenta.salt);
      locales[userKey] = cuenta;
      localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(locales));
      const base = getFirebaseBase();
      if (base) {
        try {
          await fetch(`${base}/cuentas/${encodeURIComponent(userKey)}.json`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(cuenta),
          });
        } catch {
          // Guardado local igualmente
        }
      }
      document.getElementById('pwd-actual').value = '';
      document.getElementById('pwd-nueva').value = '';
      mostrarToast('Contraseña actualizada correctamente');
    });

    document.getElementById('btn-guardar-mp').addEventListener('click', () => {
      state.config.plan = document.getElementById('cfg-plan').value;
      state.config.mpLink = document.getElementById('cfg-mp-link').value.trim();
      persistirYSincronizar();
      actualizarEncabezado();
      mostrarToast('Configuración de suscripción guardada');
    });

    document.getElementById('btn-pagar-mp').addEventListener('click', () => {
      state.config.mpLink = document.getElementById('cfg-mp-link').value.trim();
      abrirCheckoutMercadoPago(document.getElementById('cfg-plan').value);
    });

    document.getElementById('btn-conectar-sync').addEventListener('click', () => {
      const url = document.getElementById('fb-url').value.trim();
      const sala = document.getElementById('fb-sala').value.trim() || DEFAULT_SYNC_CONFIG.sala;
      const apiKey = document.getElementById('fb-apikey').value.trim();
      if (!url || !url.startsWith('https://')) {
        mostrarToast('Ingresá una URL válida de Firebase');
        return;
      }
      syncConfig = { url, sala, apiKey, manualLocal: false };
      localStorage.setItem(SYNC_KEY, JSON.stringify(syncConfig));
      state = cargarEstadoInicial();
      conectarTiempoReal();
      renderTodo();
      mostrarToast('Conectando en tiempo real...');
    });

    document.getElementById('btn-desconectar-sync').addEventListener('click', () => {
      desconectarTiempoReal({ silencioso: false, resetConfig: true });
    });

    document.getElementById('btn-exportar').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `taller-respaldo-${fechaHoyLocal()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      mostrarToast('Respaldo descargado');
    });

    document.getElementById('input-importar').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(reader.result);
          const cand = Array.isArray(parsed) ? { turnos: parsed } : parsed;
          if (!Array.isArray(cand.turnos)) throw new Error('Inválido');
          state = normalizarEstadoApp(cand);
          persistirYSincronizar();
          aplicarModoVersion();
          renderTodo();
          mostrarToast('Respaldo restaurado');
        } catch {
          mostrarToast('Archivo inválido');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    document.getElementById('btn-cargar-demo').addEventListener('click', () => {
      if (!confirm('¿Agregar 4 vehículos de prueba para demostrar el sistema?')) return;
      const hoy = fechaHoyLocal();
      const demos = [
        {
          cliente: 'Martín Gómez',
          telefono: '2966 411223',
          auto: 'VW Gol Trend 2018',
          patente: 'AC 482 KL',
          fecha: hoy,
          problema: 'Service 60.000 km + cambio de pastillas delanteras',
          estado: 'Listo',
          km: 60200,
          proximoKm: 70000,
          montoTotal: 140000,
          montoPagado: 50000,
          checklist: { luces: true, cubiertas: true, auxilio: true, scanner: true },
        },
        {
          cliente: 'Laura Fernández',
          telefono: '2966 558899',
          auto: 'Toyota Hilux 2021',
          patente: 'AE 910 RT',
          fecha: hoy,
          problema: 'Check engine encendido, pérdida de potencia en ruta',
          estado: 'Diagnóstico',
          km: 98400,
          proximoKm: 108000,
          montoTotal: 30000,
          montoPagado: 0,
          checklist: { luces: true, cubiertas: true, auxilio: true, scanner: true },
        },
        {
          cliente: 'Carlos Díaz',
          telefono: '2966 334455',
          auto: 'Ford Fiesta Kinetic 2016',
          patente: 'AA 215 MP',
          fecha: hoy,
          problema: 'Kit distribución + bomba de agua',
          estado: 'Reparación',
          km: 112000,
          proximoKm: 170000,
          montoTotal: 185000,
          montoPagado: 80000,
          checklist: { luces: true, cubiertas: false, auxilio: true, scanner: false },
        },
        {
          cliente: 'Sofía Méndez',
          telefono: '2966 770011',
          auto: 'Peugeot 208 2022',
          patente: 'AF 304 ZN',
          fecha: hoy,
          problema: 'Alineación, balanceo y control de tren delantero',
          estado: 'Espera',
          km: 41500,
          proximoKm: 51500,
          montoTotal: 38000,
          montoPagado: 0,
          checklist: { luces: true, cubiertas: true, auxilio: true, scanner: false },
        },
      ].map(normalizarTurno);

      state.turnos = [...demos, ...state.turnos];
      persistirYSincronizar();
      demos.forEach((d) => sincronizarSeguimientoPublico(d));
      renderTodo();
      mostrarPantalla('turnos');
      mostrarToast('🧪 4 autos de prueba cargados');
    });

    // Alternador al final de la ventana principal (Simple <-> Pro)
    document.getElementById('btn-toggle-version').addEventListener('click', alternarVersionSimplePro);

    // Modal Planes / Suscripción
    const dialog = document.getElementById('modal-suscripcion');
    document.getElementById('btn-open-sub').addEventListener('click', () => {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    });
    document.getElementById('btn-close-sub').addEventListener('click', () => {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    });
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog && typeof dialog.close === 'function') dialog.close();
    });

    document.querySelectorAll('[data-select-plan]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const plan = btn.dataset.selectPlan;
        state.config.plan = plan;
        state.config.modo = plan;
        persistirYSincronizar();
        aplicarModoVersion();
        renderTodo();
        if (typeof dialog.close === 'function') dialog.close();
        if (plan === 'pro' && state.config.mpLink) {
          abrirCheckoutMercadoPago('pro');
        } else {
          mostrarToast(`Modo ${plan.toUpperCase()} seleccionado`);
        }
      });
    });

    if (channel) {
      channel.onmessage = (ev) => {
        if (ev.data?.type === 'state-update' && ev.data.sala === syncConfig.sala && ev.data.state && state) {
          aplicarEstadoRemoto(ev.data.state);
        }
      };
    }
  }

  // --- Arranque ---
  initEventos();
  const urlParams = new URLSearchParams(window.location.search);
  const trackId = urlParams.get('track');
  const tallerParam = urlParams.get('taller');

  if (trackId && tallerParam) {
    iniciarPortalCliente(tallerParam, trackId);
  } else if (currentSession) {
    entrarAlSistema(currentSession);
  } else {
    document.getElementById('auth-gate').classList.remove('hidden');
  }
})();
