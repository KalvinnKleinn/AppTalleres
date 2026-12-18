(() => {
  'use strict';

  const STORAGE_KEY = 'brizuela_taller_v2';
  const LEGACY_KEY = 'brizuela';
  const SYNC_KEY = 'brizuela_sync_config_v1';
  const DEFAULT_SYNC_CONFIG = {
    url: 'https://apptalleres-6ed6e-default-rtdb.firebaseio.com',
    sala: 'brizuela-rg-taller',
  };

  const ESTADOS = {
    Espera: { label: 'EN ESPERA', cardClass: 'espera', badgeClass: 'b-espera' },
    'Reparación': { label: 'EN REPARACIÓN', cardClass: 'reparacion', badgeClass: 'b-reparacion' },
    Listo: { label: 'LISTO', cardClass: 'listo', badgeClass: 'b-listo' },
  };

  let state = cargarEstadoInicial();
  let syncConfig = cargarSyncConfig();
  let filtroEstado = 'Todos';
  let textoBusqueda = '';
  let eventSource = null;
  let toastTimer = null;
  let syncDebounceTimer = null;

  const channel = typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('brizuela_taller_sync')
    : null;

  function generarId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function fechaHoyLocal() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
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
      updatedAt: Number(t.updatedAt) || 0,
    };
  }

  function normalizarEstadoApp(raw) {
    const turnosRaw = Array.isArray(raw?.turnos) ? raw.turnos : [];
    const itemsRaw = Array.isArray(raw?.presupuesto?.items) ? raw.presupuesto.items : [];
    return {
      turnos: turnosRaw.map(normalizarTurno),
      presupuesto: {
        cliente: String(raw?.presupuesto?.cliente || ''),
        vehiculo: String(raw?.presupuesto?.vehiculo || ''),
        items: itemsRaw.map((it) => ({
          id: it.id || generarId(),
          det: String(it.det || '').trim(),
          cant: Math.max(1, Number(it.cant) || 1),
          pre: Math.max(0, Number(it.pre) || 0),
        })),
      },
      updatedAt: Number(raw?.updatedAt) || 0,
    };
  }

  function cargarEstadoInicial() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return normalizarEstadoApp(JSON.parse(saved));

      // Migrar datos del prototipo anterior si existen
      const legacy = localStorage.getItem(LEGACY_KEY);
      if (legacy) {
        const legacyArr = JSON.parse(legacy);
        if (Array.isArray(legacyArr)) {
          const migrated = normalizarEstadoApp({ turnos: legacyArr });
          localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
          return migrated;
        }
      }
    } catch {
      // Ignorar storage corrupto y empezar limpio
    }
    return normalizarEstadoApp({});
  }

  function cargarSyncConfig() {
    try {
      const raw = localStorage.getItem(SYNC_KEY);
      if (!raw) return { ...DEFAULT_SYNC_CONFIG };
      const parsed = JSON.parse(raw);
      if (parsed?.manualLocal) return { url: '', sala: parsed.sala || DEFAULT_SYNC_CONFIG.sala, manualLocal: true };
      return {
        url: parsed?.url || DEFAULT_SYNC_CONFIG.url,
        sala: parsed?.sala || DEFAULT_SYNC_CONFIG.sala,
      };
    } catch {
      return { ...DEFAULT_SYNC_CONFIG };
    }
  }

  function mostrarToast(mensaje) {
    const el = document.getElementById('toast');
    el.textContent = mensaje;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  function crearElemento(tag, opts = {}, children = []) {
    const el = document.createElement(tag);
    if (opts.className) el.className = opts.className;
    if (opts.text !== undefined) el.textContent = opts.text;
    if (opts.attrs) {
      Object.entries(opts.attrs).forEach(([k, v]) => el.setAttribute(k, v));
    }
    if (opts.onClick) el.addEventListener('click', opts.onClick);
    children.forEach((child) => {
      if (child) el.appendChild(child);
    });
    return el;
  }

  function guardarLocal() {
    state.updatedAt = Date.now();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function persistirYSincronizar({ pushCloud = true, broadcast = true } = {}) {
    guardarLocal();
    if (broadcast && channel) {
      channel.postMessage({ type: 'state-update', state });
    }
    if (pushCloud && syncConfig.url) {
      clearTimeout(syncDebounceTimer);
      syncDebounceTimer = setTimeout(() => enviarANube(), 350);
    }
  }

  // --- Navegación ---
  function mostrarPantalla(nombre) {
    const pantallas = ['turnos', 'nuevo', 'presu', 'sync'];
    pantallas.forEach((p) => {
      document.getElementById(`pantalla-${p}`).classList.toggle('hidden', p !== nombre);
      document.getElementById(`tab-${p}`).classList.toggle('active', p === nombre);
    });
    if (nombre === 'turnos') renderTurnos();
    if (nombre === 'presu') renderPresupuesto();
  }

  // --- Turnos ---
  function limpiarFormularioTurno() {
    document.getElementById('edit-id').value = '';
    document.getElementById('form-titulo').textContent = '➕ Nuevo Turno';
    ['cliente', 'telefono', 'auto', 'patente', 'problema'].forEach((id) => {
      document.getElementById(id).value = '';
    });
    document.getElementById('fecha').value = fechaHoyLocal();
    document.getElementById('estado').value = 'Espera';
  }

  function abrirNuevoTurno() {
    limpiarFormularioTurno();
    mostrarPantalla('nuevo');
  }

  function editarTurno(id) {
    const t = state.turnos.find((x) => x.id === id);
    if (!t) return;
    document.getElementById('edit-id').value = t.id;
    document.getElementById('form-titulo').textContent = '✏️ Editar Turno';
    document.getElementById('cliente').value = t.cliente;
    document.getElementById('telefono').value = t.telefono;
    document.getElementById('auto').value = t.auto;
    document.getElementById('patente').value = t.patente;
    document.getElementById('fecha').value = t.fecha || fechaHoyLocal();
    document.getElementById('problema').value = t.problema;
    document.getElementById('estado').value = t.estado;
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

    const payload = normalizarTurno({
      id: editId || generarId(),
      cliente,
      telefono: document.getElementById('telefono').value,
      auto,
      patente,
      fecha: document.getElementById('fecha').value || fechaHoyLocal(),
      problema: document.getElementById('problema').value,
      estado: document.getElementById('estado').value,
      updatedAt: Date.now(),
    });

    if (editId) {
      const idx = state.turnos.findIndex((x) => x.id === editId);
      if (idx !== -1) state.turnos[idx] = payload;
      mostrarToast('Turno actualizado');
    } else {
      state.turnos.unshift(payload);
      mostrarToast('Turno guardado');
    }

    persistirYSincronizar();
    limpiarFormularioTurno();
    mostrarPantalla('turnos');
  }

  function cambiarEstadoTurno(id, nuevoEstado) {
    const turno = state.turnos.find((x) => x.id === id);
    if (!turno || turno.estado === nuevoEstado) return;
    turno.estado = nuevoEstado;
    turno.updatedAt = Date.now();
    persistirYSincronizar();
    renderTurnos();
    mostrarToast(`Estado cambiado a: ${nuevoEstado}`);
  }

  function borrarTurno(id) {
    const turno = state.turnos.find((x) => x.id === id);
    if (!turno) return;
    if (!confirm(`¿Borrar el turno de ${turno.cliente} (${turno.patente})?`)) return;
    state.turnos = state.turnos.filter((x) => x.id !== id);
    persistirYSincronizar();
    renderTurnos();
    mostrarToast('Turno eliminado');
  }

  function avisarClienteWhatsApp(turno) {
    const tel = normalizarTelefonoWA(turno.telefono);
    if (!tel) {
      mostrarToast('Este cliente no tiene teléfono cargado');
      return;
    }
    const mensajes = {
      Espera: `Hola ${turno.cliente}, te escribimos de *Brizuela Competición*. Ya registramos tu *${turno.auto}* (${turno.patente}) en espera para revisión.`,
      'Reparación': `Hola ${turno.cliente}, te avisamos desde *Brizuela Competición* que ya estamos trabajando en tu *${turno.auto}* (${turno.patente}).`,
      Listo: `Hola ${turno.cliente}, ¡buenas noticias desde *Brizuela Competición*! Tu *${turno.auto}* (${turno.patente}) ya está *listo para retirar*.`,
    };
    const texto = encodeURIComponent(mensajes[turno.estado] || mensajes.Espera);
    window.open(`https://wa.me/${tel}?text=${texto}`, '_blank', 'noopener');
  }

  function renderTurnos() {
    const hoy = fechaHoyLocal();
    document.getElementById('totalHoy').textContent = state.turnos.filter((d) => d.fecha === hoy).length;
    document.getElementById('totalEspera').textContent = state.turnos.filter((d) => d.estado === 'Espera').length;
    document.getElementById('totalReparacion').textContent = state.turnos.filter((d) => d.estado === 'Reparación').length;
    document.getElementById('totalListo').textContent = state.turnos.filter((d) => d.estado === 'Listo').length;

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
    lista.innerHTML = '';
    document.getElementById('vacio').classList.toggle('hidden', filtrados.length > 0);

    filtrados.forEach((d) => {
      const cfg = ESTADOS[d.estado] || ESTADOS.Espera;
      const card = crearElemento('article', { className: `card ${cfg.cardClass}` }, [
        crearElemento('div', {}, [
          crearElemento('div', { className: 'card-header' }, [
            crearElemento('h3', { text: d.cliente }),
            crearElemento('span', { className: 'plate', text: d.patente }),
          ]),
          crearElemento('p', { text: `🚗 ${d.auto}` }),
          crearElemento('p', { text: `📞 ${d.telefono || 'Sin teléfono'}  |  📅 ${d.fecha || 'Sin fecha'}` }),
          crearElemento('p', { text: `🔧 ${d.problema || 'Sin descripción cargada'}` }),
        ]),
        crearElemento('span', { className: `badge ${cfg.badgeClass}`, text: cfg.label }),
        crearElemento('div', { className: 'card-actions' }, [
          crearElemento('button', {
            className: 'btn-sm btn-espera',
            text: 'Espera',
            onClick: () => cambiarEstadoTurno(d.id, 'Espera'),
          }),
          crearElemento('button', {
            className: 'btn-sm btn-rep',
            text: 'Reparación',
            onClick: () => cambiarEstadoTurno(d.id, 'Reparación'),
          }),
          crearElemento('button', {
            className: 'btn-sm btn-listo',
            text: 'Listo ✅',
            onClick: () => cambiarEstadoTurno(d.id, 'Listo'),
          }),
        ]),
        crearElemento('div', { className: 'card-tools' }, [
          crearElemento('button', {
            className: 'btn-sm btn-wa',
            text: '📲 WhatsApp',
            onClick: () => avisarClienteWhatsApp(d),
          }),
          crearElemento('button', {
            className: 'btn-sm btn-sec',
            text: '✏️ Editar',
            onClick: () => editarTurno(d.id),
          }),
          crearElemento('button', {
            className: 'btn-sm btn-danger',
            text: '🗑️',
            attrs: { title: 'Borrar turno' },
            onClick: () => borrarTurno(d.id),
          }),
        ]),
      ]);
      lista.appendChild(card);
    });
  }

  // --- Presupuestos ---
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
    persistirYSincronizar();
    renderPresupuesto();
  }

  function eliminarItemPresupuesto(id) {
    state.presupuesto.items = state.presupuesto.items.filter((x) => x.id !== id);
    persistirYSincronizar();
    renderPresupuesto();
  }

  function limpiarPresupuesto() {
    if (!state.presupuesto.items.length && !state.presupuesto.cliente && !state.presupuesto.vehiculo) return;
    if (!confirm('¿Limpiar todo el presupuesto actual?')) return;
    state.presupuesto = { cliente: '', vehiculo: '', items: [] };
    persistirYSincronizar();
    renderPresupuesto();
  }

  function generarTextoPresupuesto() {
    const { cliente, vehiculo, items } = state.presupuesto;
    const total = items.reduce((acc, it) => acc + it.cant * it.pre, 0);
    const lineas = [
      '🏁 *BRIZUELA COMPETICIÓN - Presupuesto*',
      cliente ? `👤 Cliente: ${cliente}` : '',
      vehiculo ? `🚗 Vehículo: ${vehiculo}` : '',
      '',
      ...items.map((it) => `• ${it.cant}x ${it.det}: ${formatearMoneda(it.cant * it.pre)}`),
      '',
      `*TOTAL ESTIMADO: ${formatearMoneda(total)}*`,
    ].filter((l, idx, arr) => !(l === '' && arr[idx - 1] === ''));
    return lineas.join('\n');
  }

  function renderPresupuesto() {
    document.getElementById('p-cliente').value = state.presupuesto.cliente || '';
    document.getElementById('p-vehiculo').value = state.presupuesto.vehiculo || '';

    const cont = document.getElementById('listaPresu');
    cont.innerHTML = '';
    let total = 0;

    state.presupuesto.items.forEach((it) => {
      const subtotal = it.cant * it.pre;
      total += subtotal;
      const row = crearElemento('div', { className: 'presu-item' }, [
        crearElemento('div', { className: 'presu-item-info' }, [
          crearElemento('span', { text: `${it.cant}x ${it.det}` }),
          crearElemento('small', { text: `Unitario: ${formatearMoneda(it.pre)}` }),
        ]),
        crearElemento('div', { className: 'presu-item-right' }, [
          crearElemento('b', { text: formatearMoneda(subtotal) }),
          crearElemento('button', {
            className: 'btn-sm btn-danger',
            text: '✕',
            attrs: { title: 'Quitar ítem' },
            onClick: () => eliminarItemPresupuesto(it.id),
          }),
        ]),
      ]);
      cont.appendChild(row);
    });

    document.getElementById('totalPresu').textContent = formatearMoneda(total);
  }

  // --- Sincronización en tiempo real (Firebase RTDB SSE + REST) ---
  function actualizarEstadoSyncUI(estado, texto) {
    const dot = document.getElementById('sync-dot');
    dot.className = `dot ${estado}`;
    document.getElementById('sync-label').textContent = texto;
  }

  function obtenerEndpointFirebase() {
    if (!syncConfig.url) return '';
    const base = syncConfig.url.trim().replace(/\/+$/, '');
    const sala = encodeURIComponent((syncConfig.sala || DEFAULT_SYNC_CONFIG.sala).trim() || DEFAULT_SYNC_CONFIG.sala);
    return `${base}/talleres/${sala}.json`;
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
      actualizarEstadoSyncUI('error', 'Error al sincronizar');
    }
  }

  async function descargarDeNube() {
    const endpoint = obtenerEndpointFirebase();
    if (!endpoint) return;
    try {
      const res = await fetch(endpoint);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data && (data.turnos || data.presupuesto)) {
        aplicarEstadoRemoto(data);
      } else if (state.turnos.length > 0) {
        await enviarANube();
      }
    } catch {
      actualizarEstadoSyncUI('error', 'Sin conexión a nube');
    }
  }

  function aplicarEstadoRemoto(remoteRaw) {
    const remoto = normalizarEstadoApp(remoteRaw);
    const localVacio = state.turnos.length === 0 && state.presupuesto.items.length === 0;
    if (!localVacio && remoto.updatedAt <= state.updatedAt) return;
    state = remoto;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    renderTurnos();
    renderPresupuesto();
  }

  function conectarTiempoReal() {
    desconectarTiempoReal({ silencioso: true });
    const endpoint = obtenerEndpointFirebase();
    if (!endpoint) {
      actualizarEstadoSyncUI('', 'Modo Local');
      return;
    }

    actualizarEstadoSyncUI('connecting', 'Conectando...');
    eventSource = new EventSource(endpoint);

    eventSource.onopen = () => {
      actualizarEstadoSyncUI('online', 'En vivo (PC ↔ Celular)');
    };

    const manejarEventoFirebase = (ev) => {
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
        // Ignorar keep-alive o eventos vacíos
      }
    };

    eventSource.addEventListener('put', manejarEventoFirebase);
    eventSource.addEventListener('patch', manejarEventoFirebase);

    eventSource.onerror = () => {
      actualizarEstadoSyncUI('error', 'Reconectando...');
    };
  }

  function desconectarTiempoReal({ silencioso = false } = {}) {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (!silencioso) {
      syncConfig = { url: '', sala: syncConfig.sala || DEFAULT_SYNC_CONFIG.sala, manualLocal: true };
      localStorage.setItem(SYNC_KEY, JSON.stringify(syncConfig));
      document.getElementById('fb-url').value = '';
      actualizarEstadoSyncUI('', 'Modo Local');
      mostrarToast('Sincronización en nube desactivada');
    }
  }

  // --- Respaldo JSON ---
  function exportarRespaldo() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `brizuela-respaldo-${fechaHoyLocal()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    mostrarToast('Respaldo descargado');
  }

  function importarRespaldo(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        const candidato = Array.isArray(parsed) ? { turnos: parsed } : parsed;
        if (!Array.isArray(candidato.turnos)) throw new Error('Formato inválido');
        state = normalizarEstadoApp(candidato);
        persistirYSincronizar();
        renderTurnos();
        renderPresupuesto();
        mostrarToast('Respaldo restaurado correctamente');
      } catch {
        mostrarToast('Archivo de respaldo inválido');
      }
    };
    reader.readAsText(file);
  }

  // --- Inicialización de eventos ---
  function initEventos() {
    document.getElementById('tab-turnos').addEventListener('click', () => mostrarPantalla('turnos'));
    document.getElementById('tab-nuevo').addEventListener('click', abrirNuevoTurno);
    document.getElementById('tab-presu').addEventListener('click', () => mostrarPantalla('presu'));
    document.getElementById('tab-sync').addEventListener('click', () => mostrarPantalla('sync'));

    document.getElementById('buscador').addEventListener('input', (e) => {
      textoBusqueda = e.target.value.trim();
      renderTurnos();
    });

    document.getElementById('filtros-estado').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-filter]');
      if (!btn) return;
      filtroEstado = btn.dataset.filter;
      document.querySelectorAll('#filtros-estado .pill').forEach((p) => {
        p.classList.toggle('active', p === btn);
      });
      renderTurnos();
    });

    document.getElementById('btn-guardar').addEventListener('click', guardarTurno);
    document.getElementById('btn-cancelar-turno').addEventListener('click', () => {
      limpiarFormularioTurno();
      mostrarPantalla('turnos');
    });

    document.getElementById('p-cliente').addEventListener('input', (e) => {
      state.presupuesto.cliente = e.target.value;
      persistirYSincronizar();
    });
    document.getElementById('p-vehiculo').addEventListener('input', (e) => {
      state.presupuesto.vehiculo = e.target.value;
      persistirYSincronizar();
    });
    document.getElementById('btn-agregar-presu').addEventListener('click', agregarItemPresupuesto);
    document.getElementById('btn-limpiar-presu').addEventListener('click', limpiarPresupuesto);
    document.getElementById('btn-wa-presu').addEventListener('click', () => {
      if (!state.presupuesto.items.length) {
        mostrarToast('Agregá al menos un ítem al presupuesto');
        return;
      }
      const texto = encodeURIComponent(generarTextoPresupuesto());
      window.open(`https://wa.me/?text=${texto}`, '_blank', 'noopener');
    });
    document.getElementById('btn-copiar-presu').addEventListener('click', async () => {
      if (!state.presupuesto.items.length) {
        mostrarToast('El presupuesto está vacío');
        return;
      }
      try {
        await navigator.clipboard.writeText(generarTextoPresupuesto());
        mostrarToast('Presupuesto copiado al portapapeles');
      } catch {
        mostrarToast('No se pudo copiar automáticamente');
      }
    });

    document.getElementById('fb-url').value = syncConfig.url || '';
    document.getElementById('fb-sala').value = syncConfig.sala || DEFAULT_SYNC_CONFIG.sala;

    document.getElementById('btn-conectar-sync').addEventListener('click', () => {
      const url = document.getElementById('fb-url').value.trim();
      const sala = document.getElementById('fb-sala').value.trim() || DEFAULT_SYNC_CONFIG.sala;
      if (!url || !url.startsWith('https://')) {
        mostrarToast('Ingresá una URL válida de Firebase (https://...)');
        return;
      }
      syncConfig = { url, sala, manualLocal: false };
      localStorage.setItem(SYNC_KEY, JSON.stringify(syncConfig));
      conectarTiempoReal();
      mostrarToast('Conectando en tiempo real...');
    });

    document.getElementById('btn-desconectar-sync').addEventListener('click', () => {
      desconectarTiempoReal();
    });

    document.getElementById('btn-exportar').addEventListener('click', exportarRespaldo);
    document.getElementById('input-importar').addEventListener('change', (e) => {
      importarRespaldo(e.target.files[0]);
      e.target.value = '';
    });

    if (channel) {
      channel.onmessage = (ev) => {
        if (ev.data?.type === 'state-update' && ev.data.state) {
          aplicarEstadoRemoto(ev.data.state);
        }
      };
    }
  }

  initEventos();
  limpiarFormularioTurno();
  renderTurnos();
  renderPresupuesto();
  if (syncConfig.url) conectarTiempoReal();
})();
