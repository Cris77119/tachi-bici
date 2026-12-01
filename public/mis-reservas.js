document.addEventListener('DOMContentLoaded', async () => {
    // 1. Verificar sesión
    try {
        const res = await fetch('/api/check-auth');
        if (!res.ok) window.location.href = '/login.html';
    } catch (e) {
        window.location.href = '/login.html';
    }

    // 2. Cargar reservas
    cargarReservas();
});

async function cargarReservas() {
    const contenedor = document.getElementById('lista-reservas');
    contenedor.innerHTML = '<p>Cargando tus reservas...</p>';

    try {
        const res = await fetch('/api/mis-reservas');
        const data = await res.json();

        if (!data.success) throw new Error(data.error);

        contenedor.innerHTML = '';

        if (data.reservas.length === 0) {
            contenedor.innerHTML = '<p style="text-align:center; color:white;">No tienes reservas aún. ¡Ve a buscar una bici!</p>';
            return;
        }

        data.reservas.forEach(reserva => {
            const [id, folio, fecha_inicio, fecha_fin, estado, total, anticipo, suc_rec, suc_dev] = reserva;
            
            // Formatear fechas
            const fInicio = new Date(fecha_inicio).toLocaleString('es-MX');
            const fFin = new Date(fecha_fin).toLocaleString('es-MX');

            // Generar botón de cancelar solo si está Pendiente o Confirmada
            let botonCancelar = '';
            if (estado === 'Pendiente de pago' || estado === 'Confirmada') {
                botonCancelar = `<button class="btn-cancelar" onclick="cancelarReserva(${id}, '${folio}')">Cancelar Reserva</button>`;
            }

            const div = document.createElement('div');
            div.className = 'reserva-card';
            div.innerHTML = `
                <h3>Folio: ${folio}</h3>
                <p><strong>Estado:</strong> <span class="estado ${estado.split(' ')[0]}">${estado}</span></p>
                <p><strong>Recogida:</strong> ${suc_rec} | ${fInicio}</p>
                <p><strong>Devolución:</strong> ${suc_dev} | ${fFin}</p>
                <p><strong>Total Estimado:</strong> $${total} MXN</p>
                <p><strong>Anticipo Pagado:</strong> $${anticipo} MXN</p>
                ${botonCancelar}
            `;
            contenedor.appendChild(div);
        });

    } catch (error) {
        contenedor.innerHTML = `<p style="color:var(--terracota);">${error.message}</p>`;
    }
}

async function cancelarReserva(id_reserva, folio) {
    if (!confirm(`¿Estás seguro de que quieres cancelar la reserva ${folio}?`)) return;

    try {
        const res = await fetch('/api/cancelar-reserva', {
            method: 'POST',
            headers: {'Content-Type':'application/json'},
            body: JSON.stringify({ id_reserva })
        });
        const data = await res.json();

        if (data.success) {
            alert(data.message); // Aquí te dirá cuánto se te reembolsa según la regla RN-10
            cargarReservas(); // Recargar la lista
        } else {
            alert(`Error: ${data.error}`);
        }
    } catch (err) {
        alert("Error de conexión.");
    }
}

document.getElementById('logout').addEventListener('click', async (e) => {
    e.preventDefault();
    await fetch('/api/logout', { method: 'POST' });
    window.location.href = '/login.html';
});