const express = require('express');
const oracledb = require('oracledb');
const bcrypt = require('bcrypt');
const session = require('express-session');
require('dotenv').config();

const app = express();
app.use(express.json());
app.use(express.static('public'));

app.use(session({
    secret: 'tachi-bici-secret-key',
    resave: false,
    saveUninitialized: true,
    cookie: { secure: false }
}));

async function getDBConnection() {
    const conn = await oracledb.getConnection({
        user: process.env.ORACLE_USER,
        password: process.env.ORACLE_PASSWORD,
        connectionString: process.env.ORACLE_DSN
    });
    await conn.execute("ALTER SESSION SET CURRENT_SCHEMA = BICI_OWNER");
    return conn;
}

// ================= MIDDLEWARES DE ROL =================
const soloStaff = (req, res, next) => {
    const u = req.session.user;
    if (!u || (u.rol !== 'empleado' && u.rol !== 'admin')) return res.status(403).json({ error: "Acceso denegado" });
    next();
};
const soloAdmin = (req, res, next) => {
    const u = req.session.user;
    if (!u || u.rol !== 'admin') return res.status(403).json({ error: "Acceso denegado" });
    next();
};

// ================= RUTAS GENERALES =================
app.get('/api/check-auth', (req, res) => {
    if (req.session.user) res.json({ loggedIn: true, user: req.session.user });
    else res.status(401).json({ loggedIn: false });
});

app.get('/api/inicio', async (req, res) => {
    let connection; try {
        connection = await getDBConnection();
        const tipos = await connection.execute(`SELECT t.nombre, NVL(t.descripcion, 'Bici'), t.deposito_garantia, tr.precio_hora, tr.precio_dia FROM tipo_bicicleta t JOIN tarifa tr ON t.id_tipo = tr.id_tipo WHERE tr.vigente_hasta IS NULL OR tr.vigente_hasta > SYSDATE`);
        res.json({ success: true, tipos: tipos.rows });
    } catch (err) { res.status(500).json({ error: "Error" }); } finally { if (connection) await connection.close(); }
});

app.post('/api/register', async (req, res) => {
    const { nombre, apellidos, email, telefono, fecha_nacimiento, tipo_identificacion, numero_identificacion, pais_origen, password, contacto_nombre, contacto_parentesco, contacto_telefono } = req.body;
    let connection;
    try {
        connection = await getDBConnection();
        const hash = await bcrypt.hash(password, 10);
        const resultUser = await connection.execute(
            `INSERT INTO usuario (nombre, apellidos, email, telefono, fecha_nacimiento, tipo_identificacion, numero_identificacion, pais_origen, password_hash, rol, estado_cuenta) 
             VALUES (:nombre, :apellidos, :email, :telefono, TO_DATE(:fnac, 'YYYY-MM-DD'), :tipo_id, :num_id, :pais, :hash, 'cliente', 'ACTIVA') RETURNING id_usuario INTO :id_out`,
            { nombre, apellidos, email, telefono, fnac: fecha_nacimiento, tipo_id: tipo_identificacion, num_id: numero_identificacion, pais: pais_origen || 'México', hash: hash, id_out: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT } }
        );
        const nuevoUsuarioId = resultUser.outBinds.id_out[0];
        if (contacto_nombre) {
            await connection.execute(`INSERT INTO contacto_emergencia (id_usuario, nombre, parentesco, telefono) VALUES (:id_usuario, :nombre, :parentesco, :telefono)`,
                { id_usuario: nuevoUsuarioId, nombre: contacto_nombre, parentesco: contacto_parentesco, telefono: contacto_telefono });
        }
        await connection.commit();
        res.json({ success: true, message: "Usuario registrado" });
    } catch (err) {
        if (connection) await connection.rollback();
        if (err.errorNum === 1) res.status(400).json({ error: "El correo ya está registrado." }); else res.status(500).json({ error: err.message });
    } finally { if (connection) await connection.close(); }
});

app.post('/api/login', async (req, res) => {
    const { email, password } = req.body;
    let connection;
    try {
        connection = await getDBConnection();
        const result = await connection.execute(`SELECT id_usuario, nombre, password_hash, rol, estado_cuenta FROM usuario WHERE email = :email`, { email });
        if (result.rows.length === 0) return res.status(401).json({ error: "Credenciales incorrectas." });
        const [id_usuario, nombre, hashDB, rol, estado_cuenta] = result.rows[0];
        if (estado_cuenta !== 'ACTIVA') return res.status(403).json({ error: "Cuenta bloqueada." });
        if (await bcrypt.compare(password, hashDB)) {
            req.session.user = { id: id_usuario, nombre: nombre, rol: rol };
            res.json({ success: true, nombre: nombre, rol: rol });
        } else { res.status(401).json({ error: "Credenciales incorrectas." }); }
    } catch (err) { res.status(500).json({ error: "Error en el servidor." }); } finally { if (connection) await connection.close(); }
});

app.post('/api/logout', (req, res) => { req.session.destroy(); res.json({ success: true }); });

app.post('/api/disponibilidad', async (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: "No autorizado" });
    const { id_tipo, id_sucursal, fecha_inicio, fecha_fin } = req.body;
    let connection; try {
        connection = await getDBConnection();
        const result = await connection.execute(`SELECT b.id_bicicleta, b.codigo_interno, b.marca, b.modelo, b.color FROM bicicleta b WHERE b.id_tipo = :tipo AND b.id_sucursal_actual = :suc AND b.estado NOT IN ('En mantenimiento','Fuera de servicio','Dada de baja') AND NOT EXISTS (SELECT 1 FROM reserva_detalle rd JOIN reserva rv ON rv.id_reserva = rd.id_reserva WHERE rd.id_bicicleta = b.id_bicicleta AND rv.estado IN ('Pendiente de pago','Confirmada','En curso') AND NOT (rv.fecha_fin_prog <= TO_TIMESTAMP(:ini, 'YYYY-MM-DD"T"HH24:MI') OR rv.fecha_inicio_prog >= TO_TIMESTAMP(:fin, 'YYYY-MM-DD"T"HH24:MI')))`, { tipo: id_tipo, suc: id_sucursal, ini: fecha_inicio, fin: fecha_fin });
        res.json({ success: true, bicicletas: result.rows });
    } catch (err) { res.status(500).json({ error: "Error al buscar." }); } finally { if (connection) await connection.close(); }
});

app.post('/api/cotizar', async (req, res) => {
    const { id_tipo, fecha_inicio, fecha_fin } = req.body;
    let connection; try {
        connection = await getDBConnection();
        const result = await connection.execute(`SELECT fn_calcular_costo(:tipo, TO_TIMESTAMP(:ini, 'YYYY-MM-DD"T"HH24:MI'), TO_TIMESTAMP(:fin, 'YYYY-MM-DD"T"HH24:MI')) AS costo FROM dual`, { tipo: id_tipo, ini: fecha_inicio, fin: fecha_fin });
        res.json({ success: true, costo: result.rows[0][0] });
    } catch (err) { res.status(500).json({ error: "Error al cotizar." }); } finally { if (connection) await connection.close(); }
});

app.post('/api/reservar', async (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: "Debes iniciar sesión." });
    const { id_sucursal_recogida, id_sucursal_devolucion, fecha_inicio, fecha_fin, bicicletas } = req.body;
    let connection; try {
        connection = await getDBConnection();
        const result = await connection.execute(`BEGIN sp_crear_reserva(p_id_cliente => :id_cliente, p_id_sucursal_recogida => :id_suc_rec, p_id_sucursal_devolucion => :id_suc_dev, p_fecha_inicio => TO_TIMESTAMP(:f_ini, 'YYYY-MM-DD"T"HH24:MI'), p_fecha_fin => TO_TIMESTAMP(:f_fin, 'YYYY-MM-DD"T"HH24:MI'), p_bicicletas => :bicis, p_folio => :folio_out, p_id_reserva => :id_reserva_out); END;`, { id_cliente: req.session.user.id, id_suc_rec: id_sucursal_recogida, id_suc_dev: id_sucursal_devolucion, f_ini: fecha_inicio, f_fin: fecha_fin, bicis: bicicletas, folio_out: { type: oracledb.STRING, dir: oracledb.BIND_OUT }, id_reserva_out: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT } });
        await connection.commit(); res.json({ success: true, folio: result.outBinds.folio_out });
    } catch (err) { if (connection) await connection.rollback(); if (err.errorNum >= 20000 && err.errorNum <= 20999) res.status(400).json({ error: err.message.split('\n')[0] }); else res.status(500).json({ error: "Error al procesar la reserva." }); } finally { if (connection) await connection.close(); }
});

app.post('/api/pagar', async (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: "No autorizado" });
    const { folio, monto, metodo, referencia } = req.body;
    let connection; try {
        connection = await getDBConnection();
        const resReserva = await connection.execute(`SELECT id_reserva FROM reserva WHERE folio = :folio`, { folio });
        if (resReserva.rows.length === 0) return res.status(404).json({ error: "Reserva no encontrada." });
        const id_reserva = resReserva.rows[0][0];
        await connection.execute(`INSERT INTO pago (id_reserva, monto, metodo, concepto, referencia) VALUES (:id_reserva, :monto, :metodo, 'anticipo', :referencia)`, { id_reserva, monto, metodo, referencia });
        await connection.execute(`UPDATE reserva SET estado = 'Confirmada' WHERE id_reserva = :id_reserva`, { id_reserva });
        await connection.commit(); res.json({ success: true, message: "Pago procesado" });
    } catch (err) { if (connection) await connection.rollback(); res.status(500).json({ error: "Error al procesar el pago." }); } finally { if (connection) await connection.close(); }
});

app.get('/api/mis-reservas', async (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: "No autorizado" });
    let connection; try {
        connection = await getDBConnection();
        const result = await connection.execute(`SELECT r.id_reserva, r.folio, r.fecha_inicio_prog, r.fecha_fin_prog, r.estado, r.total_estimado, r.anticipo, s_rec.nombre, s_dev.nombre FROM reserva r JOIN sucursal s_rec ON s_rec.id_sucursal = r.id_sucursal_recogida JOIN sucursal s_dev ON s_dev.id_sucursal = r.id_sucursal_devolucion WHERE r.id_cliente = :id_cliente ORDER BY r.fecha_creacion DESC`, { id_cliente: req.session.user.id });
        res.json({ success: true, reservas: result.rows });
    } catch (err) { res.status(500).json({ error: "Error al obtener reservas." }); } finally { if (connection) await connection.close(); }
});

app.post('/api/cancelar-reserva', async (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: "No autorizado" });
    const { id_reserva } = req.body;
    let connection; try {
        connection = await getDBConnection();
        const resData = await connection.execute(`SELECT fecha_inicio_prog, anticipo, estado FROM reserva WHERE id_reserva = :id_reserva AND id_cliente = :id_cliente`, { id_reserva, id_cliente: req.session.user.id });
        if (resData.rows.length === 0) return res.status(404).json({ error: "Reserva no encontrada." });
        const [fecha_inicio, anticipo, estadoActual] = resData.rows[0];
        if (estadoActual === 'Cancelada' || estadoActual === 'Finalizada' || estadoActual === 'No presentada') return res.status(400).json({ error: "Esta reserva ya no se puede cancelar." });
        const horasDiferencia = (new Date(fecha_inicio) - new Date()) / 36e5;
        let reembolso = 0, penalizacion = 0, msg = "";
        if (horasDiferencia >= 24) { reembolso = anticipo; msg = `Cancelación exitosa. Se reembolsará el 100% del anticipo ($${anticipo}).`; }
        else { reembolso = anticipo * 0.50; penalizacion = anticipo * 0.50; msg = `Cancelación exitosa. Se retiene el 50% ($${penalizacion}) y se reembolsa $${reembolso}.`; }
        await connection.execute(`UPDATE reserva SET estado = 'Cancelada' WHERE id_reserva = :id_reserva`, { id_reserva });
        if (penalizacion > 0) await connection.execute(`INSERT INTO cargo_reserva (id_reserva, tipo_cargo, monto, descripcion) VALUES (:id_reserva, 'penalización por cancelación', :monto, 'Retención 50%')`, { id_reserva, monto: penalizacion });
        await connection.execute(`UPDATE bicicleta SET estado = 'Disponible' WHERE id_bicicleta IN (SELECT id_bicicleta FROM reserva_detalle WHERE id_reserva = :id_reserva)`, { id_reserva });
        await connection.commit(); res.json({ success: true, message: msg, reembolso: reembolso });
    } catch (err) { if (connection) await connection.rollback(); res.status(500).json({ error: "Error al cancelar la reserva." }); } finally { if (connection) await connection.close(); }
});

// ================= RUTAS EMPLEADO (MOSTRADOR) =================
app.get('/api/mostrador/reservas', soloStaff, async (req, res) => {
    let connection;
    try {
        connection = await getDBConnection();
        const result = await connection.execute(
            `SELECT r.id_reserva, r.folio, r.fecha_inicio_prog, r.fecha_fin_prog, r.estado, u.nombre || ' ' || u.apellidos AS cliente,
                    s.nombre AS sucursal, r.anticipo, r.total_estimado
             FROM reserva r JOIN usuario u ON r.id_cliente = u.id_usuario JOIN sucursal s ON r.id_sucursal_recogida = s.id_sucursal
             WHERE r.estado IN ('Confirmada', 'En curso') ORDER BY r.fecha_inicio_prog ASC`
        );
        res.json({ success: true, reservas: result.rows });
    } catch (err) { res.status(500).json({ error: "Error al obtener reservas del mostrador." }); } finally { if (connection) await connection.close(); }
});

app.post('/api/mostrador/entregar', soloStaff, async (req, res) => {
    const { id_reserva } = req.body;
    let connection;
    try {
        connection = await getDBConnection();
        await connection.execute(`UPDATE reserva SET estado = 'En curso' WHERE id_reserva = :id`, { id: id_reserva });
        await connection.execute(`UPDATE bicicleta SET estado = 'En renta' WHERE id_bicicleta IN (SELECT id_bicicleta FROM reserva_detalle WHERE id_reserva = :id)`, { id: id_reserva });
        await connection.commit();
        res.json({ success: true, message: "Bicicletas entregadas. ¡Buen viaje!" });
    } catch (err) { if (connection) await connection.rollback(); res.status(500).json({ error: "Error al entregar." }); } finally { if (connection) await connection.close(); }
});

app.post('/api/mostrador/devolver', soloStaff, async (req, res) => {
    const { id_reserva, recargo_danio } = req.body;
    let connection;
    try {
        connection = await getDBConnection();
        await connection.execute(`UPDATE reserva SET estado = 'Finalizada', fecha_devolucion_real = SYSTIMESTAMP, cargo_danio = :danio WHERE id_reserva = :id`, { danio: recargo_danio || 0, id: id_reserva });
        await connection.execute(`UPDATE bicicleta SET estado = 'Disponible' WHERE id_bicicleta IN (SELECT id_bicicleta FROM reserva_detalle WHERE id_reserva = :id)`, { id: id_reserva });
        if (recargo_danio > 0) {
            await connection.execute(`INSERT INTO cargo_reserva (id_reserva, tipo_cargo, monto, descripcion) VALUES (:id, 'daño', :monto, 'Cargo por daño registrado en devolución')`, { id: id_reserva, monto: recargo_danio });
        }
        await connection.commit();
        res.json({ success: true, message: "Devolución registrada." });
    } catch (err) { if (connection) await connection.rollback(); res.status(500).json({ error: "Error al devolver." }); } finally { if (connection) await connection.close(); }
});

// Detalle de una reserva: bicis, cliente y contacto de emergencia
app.get('/api/staff/reserva/:id', soloStaff, async (req, res) => {
    let connection;
    try {
        connection = await getDBConnection();
        const bicis = await connection.execute(
            `SELECT b.codigo_interno, b.marca, b.modelo, b.color
             FROM reserva_detalle rd JOIN bicicleta b ON b.id_bicicleta = rd.id_bicicleta
             WHERE rd.id_reserva = :id`, { id: req.params.id });
        const cliente = await connection.execute(
            `SELECT u.nombre || ' ' || u.apellidos, u.telefono, u.email,
                    ce.nombre, ce.parentesco, ce.telefono
             FROM reserva r JOIN usuario u ON u.id_usuario = r.id_cliente
             LEFT JOIN contacto_emergencia ce ON ce.id_usuario = u.id_usuario
             WHERE r.id_reserva = :id FETCH FIRST 1 ROWS ONLY`, { id: req.params.id });
        res.json({ success: true, bicis: bicis.rows, cliente: cliente.rows[0] || null });
    } catch (err) { res.status(500).json({ error: "Error al obtener el detalle." }); }
    finally { if (connection) await connection.close(); }
});

// Inventario de bicicletas
app.get('/api/staff/bicicletas', soloStaff, async (req, res) => {
    let connection;
    try {
        connection = await getDBConnection();
        const result = await connection.execute(
            `SELECT b.id_bicicleta, b.codigo_interno, b.marca, b.modelo, b.color, b.estado, s.nombre
             FROM bicicleta b JOIN sucursal s ON s.id_sucursal = b.id_sucursal_actual
             ORDER BY s.nombre, b.codigo_interno`);
        res.json({ success: true, bicicletas: result.rows });
    } catch (err) { res.status(500).json({ error: "Error al obtener bicicletas." }); }
    finally { if (connection) await connection.close(); }
});

// Cambiar estado de una bici (el empleado no puede dar de baja, solo el admin)
app.post('/api/staff/bicicleta-estado', soloStaff, async (req, res) => {
    const { id_bicicleta, estado } = req.body;
    const permitidos = ['Disponible', 'En mantenimiento', 'Fuera de servicio'];
    if (req.session.user.rol === 'admin') permitidos.push('Dada de baja');
    if (!permitidos.includes(estado)) return res.status(400).json({ error: "Estado no permitido." });
    let connection;
    try {
        connection = await getDBConnection();
        const r = await connection.execute(
            `UPDATE bicicleta SET estado = :estado WHERE id_bicicleta = :id AND estado <> 'En renta'`,
            { estado, id: id_bicicleta });
        if (r.rowsAffected === 0) { await connection.rollback(); return res.status(400).json({ error: "No se puede cambiar (¿está en renta?)." }); }
        await connection.commit();
        res.json({ success: true, message: "Estado actualizado." });
    } catch (err) { if (connection) await connection.rollback(); res.status(500).json({ error: "Error al actualizar." }); }
    finally { if (connection) await connection.close(); }
});

// ================= RUTAS ADMINISTRADOR =================
app.get('/api/admin/reportes', soloAdmin, async (req, res) => {
    let connection;
    try {
        connection = await getDBConnection();
        const stats = await connection.execute(`SELECT COUNT(*) as total_reservas, SUM(total_estimado) as ingresos FROM reserva WHERE estado IN ('Confirmada', 'En curso', 'Finalizada')`);
        const topBicis = await connection.execute(
            `SELECT b.codigo_interno, COUNT(*) as veces FROM reserva_detalle rd JOIN bicicleta b ON rd.id_bicicleta = b.id_bicicleta
             GROUP BY b.codigo_interno ORDER BY veces DESC FETCH FIRST 5 ROWS ONLY`
        );
        res.json({ success: true, stats: stats.rows[0], topBicis: topBicis.rows });
    } catch (err) { res.status(500).json({ error: "Error al cargar reportes." }); } finally { if (connection) await connection.close(); }
});

app.get('/api/admin/usuarios', soloAdmin, async (req, res) => {
    let connection;
    try {
        connection = await getDBConnection();
        const result = await connection.execute(
            `SELECT id_usuario, nombre || ' ' || apellidos, email, telefono, rol, estado_cuenta, id_sucursal FROM usuario ORDER BY id_usuario`);
        res.json({ success: true, usuarios: result.rows, yo: req.session.user.id });
    } catch (err) { res.status(500).json({ error: "Error al obtener usuarios." }); }
    finally { if (connection) await connection.close(); }
});

app.post('/api/admin/usuario-rol', soloAdmin, async (req, res) => {
    const { id_usuario, rol } = req.body;
    if (!['cliente', 'empleado', 'admin'].includes(rol)) return res.status(400).json({ error: "Rol inválido." });
    if (Number(id_usuario) === req.session.user.id) return res.status(400).json({ error: "No puedes cambiar tu propio rol." });
    let connection;
    try {
        connection = await getDBConnection();
        await connection.execute(`UPDATE usuario SET rol = :rol WHERE id_usuario = :id`, { rol, id: id_usuario });
        await connection.commit();
        res.json({ success: true, message: "Rol actualizado." });
    } catch (err) { if (connection) await connection.rollback(); res.status(500).json({ error: "Error al cambiar el rol." }); }
    finally { if (connection) await connection.close(); }
});

app.post('/api/admin/usuario-estado', soloAdmin, async (req, res) => {
    const { id_usuario, estado_cuenta } = req.body;
    if (!['ACTIVA', 'BLOQUEADA'].includes(estado_cuenta)) return res.status(400).json({ error: "Estado inválido." });
    if (Number(id_usuario) === req.session.user.id) return res.status(400).json({ error: "No puedes bloquear tu propia cuenta." });
    let connection;
    try {
        connection = await getDBConnection();
        await connection.execute(`UPDATE usuario SET estado_cuenta = :e WHERE id_usuario = :id`, { e: estado_cuenta, id: id_usuario });
        await connection.commit();
        res.json({ success: true, message: "Cuenta actualizada." });
    } catch (err) { if (connection) await connection.rollback(); res.status(500).json({ error: "Error al actualizar la cuenta." }); }
    finally { if (connection) await connection.close(); }
});

app.get('/api/admin/reservas', soloAdmin, async (req, res) => {
    let connection;
    try {
        connection = await getDBConnection();
        const result = await connection.execute(
            `SELECT r.folio, u.nombre || ' ' || u.apellidos, s.nombre, r.fecha_inicio_prog, r.fecha_fin_prog, r.estado, r.total_estimado
             FROM reserva r JOIN usuario u ON u.id_usuario = r.id_cliente
             JOIN sucursal s ON s.id_sucursal = r.id_sucursal_recogida
             ORDER BY r.fecha_creacion DESC FETCH FIRST 100 ROWS ONLY`);
        res.json({ success: true, reservas: result.rows });
    } catch (err) { res.status(500).json({ error: "Error al obtener reservas." }); }
    finally { if (connection) await connection.close(); }
});

app.get('/api/admin/reportes-extra', soloAdmin, async (req, res) => {
    let connection;
    try {
        connection = await getDBConnection();
        const porSucursal = await connection.execute(
            `SELECT s.nombre, COUNT(*), NVL(SUM(r.total_estimado), 0)
             FROM reserva r JOIN sucursal s ON s.id_sucursal = r.id_sucursal_recogida
             WHERE r.estado IN ('Confirmada','En curso','Finalizada') GROUP BY s.nombre ORDER BY 3 DESC`);
        const porEstado = await connection.execute(`SELECT estado, COUNT(*) FROM reserva GROUP BY estado ORDER BY 2 DESC`);
        res.json({ success: true, porSucursal: porSucursal.rows, porEstado: porEstado.rows });
    } catch (err) { res.status(500).json({ error: "Error al cargar reportes." }); }
    finally { if (connection) await connection.close(); }
});

// ================= EMPLEADO: SUCURSAL Y RESERVAS EN MOSTRADOR =================
// Datos del empleado en sesión, con su sucursal asignada (siempre desde la BD)
app.get('/api/staff/yo', soloStaff, async (req, res) => {
    let connection;
    try {
        connection = await getDBConnection();
        const r = await connection.execute(
            `SELECT u.nombre || ' ' || u.apellidos, u.rol, u.id_sucursal, s.nombre
             FROM usuario u LEFT JOIN sucursal s ON s.id_sucursal = u.id_sucursal
             WHERE u.id_usuario = :id`, { id: req.session.user.id });
        if (r.rows.length === 0) return res.status(404).json({ error: "Usuario no encontrado." });
        const [nombre, rol, id_sucursal, sucursal] = r.rows[0];
        res.json({ success: true, nombre, rol, id_sucursal, sucursal });
    } catch (err) { res.status(500).json({ error: "Error al obtener tu sucursal." }); }
    finally { if (connection) await connection.close(); }
});

// Sucursales y tipos de bicicleta para los formularios
app.get('/api/staff/catalogo', soloStaff, async (req, res) => {
    let connection;
    try {
        connection = await getDBConnection();
        const sucursales = await connection.execute(`SELECT id_sucursal, nombre FROM sucursal ORDER BY nombre`);
        const tipos = await connection.execute(`SELECT id_tipo, nombre FROM tipo_bicicleta ORDER BY nombre`);
        res.json({ success: true, sucursales: sucursales.rows, tipos: tipos.rows });
    } catch (err) { res.status(500).json({ error: "Error al obtener el catálogo." }); }
    finally { if (connection) await connection.close(); }
});

// Buscar clientes por nombre, correo o teléfono
app.get('/api/staff/clientes', soloStaff, async (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    if (q.length < 2) return res.json({ success: true, clientes: [] });
    const like = '%' + q + '%';
    let connection;
    try {
        connection = await getDBConnection();
        const r = await connection.execute(
            `SELECT id_usuario, nombre || ' ' || apellidos, email, telefono
             FROM usuario
             WHERE rol = 'cliente' AND estado_cuenta = 'ACTIVA'
               AND (LOWER(nombre || ' ' || apellidos) LIKE :q1 OR LOWER(email) LIKE :q2 OR telefono LIKE :q3)
             ORDER BY nombre FETCH FIRST 10 ROWS ONLY`,
            { q1: like, q2: like, q3: like });
        res.json({ success: true, clientes: r.rows });
    } catch (err) { res.status(500).json({ error: "Error al buscar clientes." }); }
    finally { if (connection) await connection.close(); }
});

// Crear una reserva a nombre de un cliente (reserva en mostrador)
app.post('/api/staff/reservar', soloStaff, async (req, res) => {
    const { id_cliente, id_sucursal_recogida, id_sucursal_devolucion, fecha_inicio, fecha_fin, bicicletas } = req.body;
    if (!id_cliente || !Array.isArray(bicicletas) || bicicletas.length === 0) return res.status(400).json({ error: "Faltan datos de la reserva." });
    let connection;
    try {
        connection = await getDBConnection();
        const cli = await connection.execute(
            `SELECT 1 FROM usuario WHERE id_usuario = :id AND rol = 'cliente' AND estado_cuenta = 'ACTIVA'`, { id: id_cliente });
        if (cli.rows.length === 0) return res.status(400).json({ error: "Cliente no válido o con la cuenta bloqueada." });

        const result = await connection.execute(
            `BEGIN sp_crear_reserva(p_id_cliente => :id_cliente, p_id_sucursal_recogida => :id_suc_rec, p_id_sucursal_devolucion => :id_suc_dev, p_fecha_inicio => TO_TIMESTAMP(:f_ini, 'YYYY-MM-DD"T"HH24:MI'), p_fecha_fin => TO_TIMESTAMP(:f_fin, 'YYYY-MM-DD"T"HH24:MI'), p_bicicletas => :bicis, p_folio => :folio_out, p_id_reserva => :id_reserva_out); END;`,
            { id_cliente, id_suc_rec: id_sucursal_recogida, id_suc_dev: id_sucursal_devolucion, f_ini: fecha_inicio, f_fin: fecha_fin, bicis: bicicletas.join(','),
              folio_out: { type: oracledb.STRING, dir: oracledb.BIND_OUT }, id_reserva_out: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT } });
        await connection.commit();

        let total = null, anticipo = null;
        try {
            const d = await connection.execute(`SELECT total_estimado, anticipo FROM reserva WHERE id_reserva = :id`, { id: result.outBinds.id_reserva_out });
            total = d.rows[0][0]; anticipo = d.rows[0][1];
        } catch (e) { /* la reserva ya quedó creada; solo no mostramos montos */ }

        res.json({ success: true, folio: result.outBinds.folio_out, total_estimado: total, anticipo });
    } catch (err) {
        if (connection) await connection.rollback();
        if (err.errorNum >= 20000 && err.errorNum <= 20999) res.status(400).json({ error: err.message.split('\n')[0] });
        else res.status(500).json({ error: "Error al procesar la reserva." });
    } finally { if (connection) await connection.close(); }
});

// Admin: asignar sucursal a un empleado
app.post('/api/admin/usuario-sucursal', soloAdmin, async (req, res) => {
    const { id_usuario, id_sucursal } = req.body;
    const suc = id_sucursal ? Number(id_sucursal) : null;
    let connection;
    try {
        connection = await getDBConnection();
        await connection.execute(`UPDATE usuario SET id_sucursal = :suc WHERE id_usuario = :id`, { suc, id: id_usuario });
        await connection.commit();
        res.json({ success: true, message: "Sucursal asignada." });
    } catch (err) { if (connection) await connection.rollback(); res.status(500).json({ error: "Error al asignar la sucursal." }); }
    finally { if (connection) await connection.close(); }
});

app.listen(process.env.PORT, () => { console.log(`Servidor TACHI-BICI en http://localhost:${process.env.PORT}`); });