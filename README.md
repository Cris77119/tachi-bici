# TACHI-BICI

Sistema web de renta de bicicletas con tres roles: cliente, empleado (mostrador) y administrador.

Repositorio: https://github.com/Cris77119/tachi-bici

## Tecnologías
- Frontend: HTML, CSS y JavaScript
- Backend: Node.js + Express
- Base de datos: Oracle XE en Docker (SQL y PL/SQL)
- Seguridad: bcrypt, express-session, variables bind, control de acceso por rol

## Arquitectura
Navegador (public/*) -> fetch /api/... -> Node + Express (server.js) -> oracledb -> Oracle XE (Docker)

## Funciones
- Cliente: registro, login, búsqueda de bicicletas, cotización, reserva, pago del anticipo y cancelación.
- Empleado: reservas activas, detalle del cliente, entrega y recepción de bicicletas, nueva reserva en mostrador, inventario y sucursal asignada.
- Administrador: reportes, usuarios y roles, asignación de sucursales, bicicletas y reservas.

## Ciclo de una reserva
Pendiente de pago -> Confirmada -> En curso -> Finalizada (o Cancelada)

## Requisitos
- Node.js
- Docker con Oracle XE en ejecución
- Oracle SQL Developer (opcional)

## Instalación
1. Clonar e instalar dependencias:
   ```
   git clone https://github.com/Cris77119/tachi-bici.git
   cd tachi-bici
   npm install
   ```
2. Crear un archivo `.env` a partir de `.env.example` con tus datos.
3. Crear la base de datos ejecutando el script de la carpeta `database/` en SQL Developer.
4. Iniciar el servidor:
   ```
   npm start
   ```
5. Abrir http://localhost:3000

## Roles
Todo registro nuevo es cliente. Para crear un administrador o empleado, regístrate y cambia el rol en SQL Developer:
```
UPDATE usuario SET rol = 'admin' WHERE email = 'tu_correo@ejemplo.com';
COMMIT;
```
Después, el administrador puede cambiar roles y asignar sucursales desde su panel.
