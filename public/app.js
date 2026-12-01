let seleccionadas = [];
let datosBusqueda = {};
let costoBici = 0;

window.addEventListener('DOMContentLoaded', async () => {
    // 1. Catálogo (Intentamos desde Oracle, si falla, mostramos uno por defecto)
    try {
        const resData = await fetch('/api/inicio');
        const data = await resData.json();
        
        if (data.success && data.tipos.length > 0) {
            const catalogoHTML = data.tipos.map(t => `
                <div class="catalogo-card">
                    <h3>${t[0]}</h3>
                    <p>${t[1]}</p>
                    <p class="precio">$${t[3]} / hora · $${t[4]} / día</p>
                    <p class="deposito">Depósito: $${t[2]}</p>
                </div>
            `).join('');
            document.getElementById('catalogo-tipos').innerHTML = catalogoHTML;
        } else {
            throw new Error("DB Vacia");
        }
    } catch (e) { 
        // Catálogo de respaldo (Si la base de datos está vacía)
        document.getElementById('catalogo-tipos').innerHTML = `
            <div class="catalogo-card"><h3>Urbana</h3><p>Ideal para el Centro Histórico.</p><p class="precio">$50 / hora</p></div>
            <div class="catalogo-card"><h3>Montaña</h3><p>Terracería y alrededores.</p><p class="precio">$70 / hora</p></div>
            <div class="catalogo-card"><h3>Eléctrica</h3><p>Sube al Fortín sin esfuerzo.</p><p class="precio">$120 / hora</p></div>
            <div class="catalogo-card"><h3>Tándem</h3><p>Paseos en pareja.</p><p class="precio">$100 / hora</p></div>
        `;
    }

    // 2. Lógica para el menú de usuario
    try {
        const resAuth = await fetch('/api/check-auth');
        const authData = await resAuth.json();
        const menu = document.getElementById('menu-usuario');
        
        if (authData.loggedIn) {
            menu.innerHTML = `
                <a href="mis-reservas.html" style="color:var(--crema); text-decoration:none; font-size:14px; font-weight:bold;">Mis Reservas</a>
                <a href="#" id="logout" style="color:var(--terracota); text-decoration:none; font-size:14px; font-weight:bold;">Cerrar Sesión</a>
            `;
            document.getElementById('logout').addEventListener('click', async (ev) => {
                ev.preventDefault();
                await fetch('/api/logout', { method: 'POST' });
                window.location.reload();
            });
        } else {
            menu.innerHTML = `
                <a href="login.html" style="color:var(--crema); text-decoration:none; font-size:14px; font-weight:bold;">Iniciar Sesión</a>
            `;
        }
    } catch (e) {}

    // 3. Bloqueo del año 2026
    const inputsFecha = ['fecha_inicio', 'fecha_fin'];
    inputsFecha.forEach(id => {
        const input = document.getElementById(id);
        if(input) {
            input.addEventListener('input', function() {
                let valor = this.value;
                if (valor) {
                    let partes = valor.split('-');
                    if (partes[0] !== '2026') {
                        partes[0] = '2026';
                        this.value = partes.join('-');
                    }
                }
            });
        }
    });
});

async function buscarBicis() {
    const id_sucursal = document.getElementById('sucursal').value;
    const id_tipo = document.getElementById('tipo').value;
    const fecha_inicio = document.getElementById('fecha_inicio').value;
    const fecha_fin = document.getElementById('fecha_fin').value;

    if (!fecha_inicio || !fecha_fin) return alert("Selecciona fechas de inicio y fin.");

    const anioInicio = new Date(fecha_inicio).getFullYear();
    const anioFin = new Date(fecha_fin).getFullYear();
    
    if (anioInicio !== 2026 || anioFin !== 2026) return alert("Las reservas solo se pueden realizar para el año 2026.");
    if (new Date(fecha_fin) <= new Date(fecha_inicio)) return alert("La fecha de fin debe ser posterior a la fecha de inicio.");

    datosBusqueda = { id_tipo, id_sucursal, fecha_inicio, fecha_fin };
    const contenedor = document.getElementById('resultados');
    contenedor.innerHTML = '<p style="color:white;">Buscando...</p>';

    try {
        const res = await fetch('/api/disponibilidad', {
            method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(datosBusqueda)
        });
        const data = await res.json();
        
        if (!data.success) throw new Error(data.error);

        contenedor.innerHTML = '';
        seleccionadas = [];
        actualizarPanel();

        if (data.bicicletas.length === 0) {
            contenedor.innerHTML = '<p style="color:var(--terracota);">No hay bicicletas disponibles en ese horario.</p>';
            return;
        }

        const resCot = await fetch('/api/cotizar', {
            method: 'POST', headers: {'Content-Type':'application/json'}, 
            body: JSON.stringify({ id_tipo, fecha_inicio, fecha_fin })
        });
        const dataCot = await resCot.json();
        costoBici = dataCot.costo;

        data.bicicletas.forEach(bici => {
            const div = document.createElement('div');
            div.className = 'bike-card';
            div.innerHTML = `
                <h3>${bici[1]}</h3>
                <p>${bici[2]} ${bici[3]} (${bici[4]})</p>
                <p style="color:var(--terracota); font-weight:bold;">$${costoBici} MXN</p>
            `;
            div.onclick = () => {
                div.classList.toggle('selected');
                if (seleccionadas.includes(bici[0])) {
                    seleccionadas = seleccionadas.filter(id => id !== bici[0]);
                } else {
                    if (seleccionadas.length >= 5) { alert("Máximo 5 bicis."); div.classList.remove('selected'); return; }
                    seleccionadas.push(bici[0]);
                }
                actualizarPanel();
            };
            contenedor.appendChild(div);
        });
    } catch (error) {
        contenedor.innerHTML = `<p style="color:var(--terracota); font-weight:bold;">${error.message}</p>`;
    }
}

function actualizarPanel() {
    const panel = document.getElementById('panel-reserva');
    if (seleccionadas.length > 0) {
        panel.classList.add('show');
        document.getElementById('texto-reserva').innerText = `${seleccionadas.length} bicicletas`;
        document.getElementById('total-costo').innerText = (costoBici * seleccionadas.length).toFixed(2);
    } else {
        panel.classList.remove('show');
    }
}

async function confirmarReserva() {
    if (seleccionadas.length === 0) return;
    
    const payload = {
        id_sucursal_recogida: datosBusqueda.id_sucursal,
        id_sucursal_devolucion: datosBusqueda.id_sucursal,
        fecha_inicio: datosBusqueda.fecha_inicio,
        fecha_fin: datosBusqueda.fecha_fin,
        bicicletas: seleccionadas.join(',')
    };

    try {
        const res = await fetch('/api/reservar', {
            method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(payload)
        });
        const data = await res.json();

        if (data.success) {
            const total = (costoBici * seleccionadas.length).toFixed(2);
            const anticipo = (costoBici * seleccionadas.length * 0.30).toFixed(2);
            window.location.href = `/pago.html?folio=${data.folio}&total=${total}&anticipo=${anticipo}`;
        } else {
            alert(`Error: ${data.error}`);
        }
    } catch (err) { alert("Error de conexión."); }
}