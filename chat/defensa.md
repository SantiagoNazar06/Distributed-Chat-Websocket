# TP1 — Documentación para Defensa Oral
### Chat Distribuido Multi-Servidor con WebSockets

---

## Tabla de Contenidos
1. [Visión General del Proyecto](#1-visión-general-del-proyecto)
2. [Arquitectura General](#2-arquitectura-general)
3. [Archivo `package.json`](#3-archivo-packagejson)
4. [Servidor — `chat-server.js`](#4-servidor--chat-serverjs)
   - [4.1 Argumentos de arranque y configuración inicial](#41-argumentos-de-arranque-y-configuración-inicial)
   - [4.2 Protocolo de unión entre servidores (server-join)](#42-protocolo-de-unión-entre-servidores-server-join)
   - [4.3 Handler de mensajes entrantes de clientes](#43-handler-de-mensajes-entrantes-de-clientes)
   - [4.4 Funciones auxiliares del servidor](#44-funciones-auxiliares-del-servidor)
5. [Cliente — `chat-client.html`](#5-cliente--chat-clienthtml)
   - [5.1 Interfaz visual (HTML + CSS)](#51-interfaz-visual-html--css)
   - [5.2 Lógica JavaScript del cliente](#52-lógica-javascript-del-cliente)
6. [Flujos de Comunicación Completos](#6-flujos-de-comunicación-completos)
7. [Historial de Commits — Proceso de Desarrollo Paso a Paso](#7-historial-de-commits--proceso-de-desarrollo-paso-a-paso)
8. [Ingeniería Inversa — Por Qué Se Hizo Cada Cambio](#8-ingeniería-inversa--por-qué-se-hizo-cada-cambio)
9. [Resumen de Estructuras de Datos Clave](#9-resumen-de-estructuras-de-datos-clave)
10. [Preguntas Frecuentes en Defensas](#10-preguntas-frecuentes-en-defensas)

---

## 1. Visión General del Proyecto

El TP1 es un **sistema de chat distribuido** con las siguientes características:

| Característica | Detalle |
|---|---|
| Protocolo de red | WebSocket (full-duplex, sobre TCP) |
| Formato de mensajes | JSON |
| Salas de chat | Multiple (general, gaming, coding) |
| Topología | N servidores en red peer-to-peer |
| Lista de usuarios | Sincronizada entre todos los servidores |
| Librería Node.js | `ws` v8.22.2 |

**Problema que resuelve:** varios usuarios pueden conectarse a *distintos* servidores y aun así:
- verse mutuamente en la lista de usuarios online de una sala
- recibir los mensajes de chat de los otros

---

## 2. Arquitectura General

```mermaid
flowchart TD
    C1["Cliente A\n(browser)"] -- WebSocket --> S1["Servidor S1\npuerto 9000"]
    C2["Cliente B\n(browser)"] -- WebSocket --> S1
    C3["Cliente C\n(browser)"] -- WebSocket --> S2["Servidor S2\npuerto 9001"]
    S1 -- "server-join / broadcast / user-list-sync" --> S2
    S2 -- "server-join / broadcast / user-list-sync" --> S1
```

> [!NOTE]
> Cada servidor mantiene dos tipos de sockets abiertos:
> - **Sockets de cliente** (`ws.isServer === undefined/false`): son los navegadores que se conectan.
> - **Sockets de servidor** (`ws.isServer === true`): son conexiones a *otros* servidores del mismo sistema distribuido.

---

## 3. Archivo `package.json`

```json
{
  "dependencies": {
    "ws": "^8.22.2"
  }
}
```

**Única dependencia:** la librería `ws`. Es la implementación de WebSocket más usada en Node.js. Provee:
- `WebSocketServer` — para escuchar conexiones entrantes
- `WebSocket` — para abrir conexiones salientes (cliente WebSocket)

---

## 4. Servidor — `chat-server.js`

### 4.1 Argumentos de arranque y configuración inicial

```js
const serverId      = process.argv[2];           // ej: "s1"
const myPort        = process.argv[3];           // ej: "9000"
const knownServerURL = process.argv[4] === 'none' ? null : process.argv[4]; // ej: "ws://127.0.0.1:9000"
const myIp          = process.argv[5] || '127.0.0.1';
```

| Parámetro | Descripción |
|---|---|
| `serverId` | Identificador único del servidor (string) |
| `myPort` | Puerto donde este servidor escucha conexiones |
| `knownServerURL` | URL de **otro** servidor al que conectarse para entrar a la red. `none` si es el primero |
| `myIp` | IP pública de este servidor (para anunciarse a los demás) |

**Ejemplo de inicio:**
```bash
# Primer servidor (no conoce a nadie)
node chat-server.js s1 9000 none 192.168.1.5

# Segundo servidor (se conecta a s1 para unirse)
node chat-server.js s2 9001 ws://192.168.1.5:9000 192.168.1.10
```

```js
const wss = new WebSocketServer({ port: parseInt(myPort) });
let knownServers = new Map();
```

- `wss` → el servidor WebSocket que escucha en `myPort`
- `knownServers` → **Map** que lleva registro de todos los servidores conocidos. Clave: URL o ID del servidor. Valor: `{ socket, url }`

---

### 4.2 Protocolo de unión entre servidores (server-join)

Este protocolo es el corazón de la **distribución**. Se activa cuando un servidor nuevo quiere unirse a la red. Tiene 4 pasos:

```mermaid
sequenceDiagram
    participant S2 as Servidor S2 (nuevo)
    participant S1 as Servidor S1 (existente)
    participant S3 as Servidor S3 (ya en la red)

    S2->>S1: (1) server-join { serverId, url }
    S1->>S2: (2) other-servers [ url_S3, ... ]
    S2->>S3: (3) server-joined { name: url_S2 }
    S3->>S2: (4) sendLocalStateTo → user-list-sync
    S1->>S2: (4) sendLocalStateTo → user-list-sync
```

#### Paso 1 — S2 abre la conexión y manda `server-join`

```js
// En el bloque if (knownServerURL) { ... }
const conn = new WebSocket(knownServerURL);

conn.on('open', () => {
    const myURL = `ws://${myIp}:${myPort}`
    const joinMessage = {
        action: 'server-join',
        url: myURL,       // "cómo me pueden contactar"
        serverId: serverId
    }
    conn.send(JSON.stringify(joinMessage));
});
```

**¿Qué hace S2?** Cuando el socket se abre, se presenta ante S1 con su URL e ID.

#### Paso 2 — S1 recibe `server-join` y responde con `other-servers`

```js
// En el handler wss.on('connection') → ws.on('message')
if (data.action === 'server-join') {
    const remoteId = data.serverId || data.url;

    ws.isServer = true;      // marca este socket como "pertenece a un servidor"
    ws.serverId = remoteId;
    ws.serverUrl = data.url;

    knownServers.set(remoteId, { socket: ws, url: data.url });

    // Recolecta las URLs de todos los demás servidores conocidos
    const otherServerUrls = [];
    knownServers.forEach((info, id) => {
        if (id !== remoteId) otherServerUrls.push(info.url);
    });

    // Le responde con la lista de otros servidores
    ws.send(JSON.stringify({
        response: 'other-servers',
        other_servers: otherServerUrls
    }));

    // Le manda el estado actual (usuarios locales) → sincronización inicial
    sendLocalStateTo(ws);
}
```

> [!IMPORTANT]
> `ws.isServer = true` es el flag que distingue un socket de cliente de uno de servidor. Esto afecta TODA la lógica posterior.

#### Paso 3 — S2 recibe `other-servers` y se conecta a cada uno

```js
conn.on('message', (rawData) => {
    const data = JSON.parse(rawData);

    if (data.response === 'other-servers') {
        // Registra a S1 en knownServers
        knownServers.set(knownServerURL, { socket: conn, url: knownServerURL });

        // Se conecta a cada servidor adicional (S3, S4, ...)
        data.other_servers.forEach(targetUrl => {
            if (!knownServers.has(targetUrl)) {
                const extraConn = new WebSocket(targetUrl);

                extraConn.on('open', () => {
                    extraConn.isServer = true;
                    extraConn.serverUrl = targetUrl;
                    knownServers.set(targetUrl, { socket: extraConn, url: targetUrl });

                    // Se presenta ante el servidor adicional con server-joined
                    extraConn.send(JSON.stringify({
                        action: 'server-joined',
                        name: `ws://${myIp}:${myPort}`
                    }));
                });

                // Listener para mensajes futuros de este servidor
                extraConn.on('message', (rawData) => {
                    handlerServerMessage(JSON.parse(rawData), extraConn);
                });

                extraConn.on('close', () => {
                    knownServers.delete(targetUrl);
                    dropPeerUsers(extraConn); // limpia usuarios remotos de este servidor
                });
            }
        });
    }
    handlerServerMessage(data, conn); // procesa también el mensaje de other-servers si tiene más info
});
```

#### Paso 4 — S3 recibe `server-joined` y registra a S2

```js
if (data.action === "server-joined") {
    ws.isServer = true;
    ws.serverUrl = data.name;

    knownServers.set(data.name, { socket: ws, url: data.name });

    console.log(`[${serverId}] Servidor registrado vía server-joined: ${data.name}`);

    // Sincroniza el estado local con el nuevo servidor
    sendLocalStateTo(ws);
}
```

---

### 4.3 Handler de mensajes entrantes de clientes

```js
wss.on('connection', (ws, request) => {
    ws.currentRoom = null;
    ws.username = 'Anonymous';
    // ...
});
```

Cada socket nuevo arranca con `currentRoom = null` y `username = 'Anonymous'`.

#### `client-join` — el usuario entra a una sala

```js
if (data.action === 'client-join') {
    const previousRoom = ws.currentRoom;
    ws.currentRoom = data.room;
    ws.username = data.username;

    // Avisa a la nueva sala que alguien entró
    broadcastToRoom(ws.currentRoom, {
        type: 'system',
        text: `${ws.username} entered the room.`
    }, ws); // ws como skipClient: el que entra no se manda el mensaje a sí mismo

    // Actualiza lista de usuarios en la nueva sala (local + remota)
    sendUserListSync(ws.currentRoom);

    // Si venía de otra sala, actualiza esa también
    if (previousRoom && previousRoom !== ws.currentRoom) {
        broadcastToRoom(previousRoom, { type: 'system', text: `${ws.username} changed rooms.` });
        sendUserListSync(previousRoom);
    }
}
```

#### `message` — el usuario envía un mensaje de chat

```js
if (data.action === 'message') {
    broadcastToRoom(data.room, {
        type: 'chat',
        username: data.username,
        text: data.text,
        timestamp: data.timestamp
    }, ws); // ws como skipClient: el que lo envió ya lo renderizó localmente
}
```

#### `close` — el socket se cierra

```js
ws.on('close', () => {
    // Caso 1: era un servidor → se borra de knownServers y se limpian sus usuarios remotos
    if (ws.isServer) {
        knownServers.forEach((peer, id) => { if (peer.socket === ws) knownServers.delete(id); });
        dropPeerUsers(ws);
        return;
    }
    // Caso 2: era un cliente → avisa a la sala y actualiza lista
    const exitedRoom = ws.currentRoom;
    if (exitedRoom) {
        broadcastToRoom(exitedRoom, {
            type: 'system',
            text: `${ws.username} disconnected from chat.`
        });
        sendUserListSync(exitedRoom);
    }
});
```

---

### 4.4 Funciones auxiliares del servidor

#### `broadcastToRoom(room, payloadObj, skipClient, fromServer)`

Envía un mensaje a **todos los clientes** de una sala, y además a **todos los demás servidores** (a menos que `fromServer === true`, para evitar loops).

```js
function broadcastToRoom(room, payloadObj, skipClient = null, fromServer = false) {
    const outboundString = JSON.stringify(payloadObj);

    // 1. Envío a clientes locales de esta sala
    wss.clients.forEach((client) => {
        if (client !== skipClient && !client.isServer &&
            client.readyState === WebSocket.OPEN && client.currentRoom === room) {
            client.send(outboundString);
        }
    });

    // 2. Si el mensaje vino de un servidor, NO reenviar (evita bucle infinito)
    if (fromServer) return;

    // 3. Reenvío a otros servidores (con deduplicación de sockets)
    const peerMessage = JSON.stringify({ action: 'broadcast', room, payload: payloadObj });
    const sent = new Set(); // evita enviar dos veces si un servidor tiene dos entradas en el Map
    knownServers.forEach((peer) => {
        if (sent.has(peer.socket)) return;
        sent.add(peer.socket);
        if (peer.socket.readyState === WebSocket.OPEN) {
            peer.socket.send(peerMessage);
        }
    });
}
```

> [!TIP]
> El `Set sent` evita el problema de **sockets duplicados**: si el mismo socket de servidor está registrado con dos claves distintas en `knownServers`, se envía el mensaje solo una vez.

#### `handlerServerMessage(data, socket)`

Procesa mensajes que vienen *de* otros servidores:

```js
function handlerServerMessage(data, socket) {
    // Un servidor nos manda un broadcast (mensaje de chat de un cliente remoto)
    if (data.action === 'broadcast' && data.room) {
        broadcastToRoom(data.room, data.payload, null, true); // fromServer=true → no reenviar
    }

    // Un servidor nos manda su lista de usuarios para sincronizar
    if (data.action === 'user-list-sync' && data.room && data.from) {
        if (socket) socket.peerServerId = data.from; // asocia el socket con el ID del servidor
        if (!remoteUsers.has(data.from)) remoteUsers.set(data.from, new Map());
        remoteUsers.get(data.from).set(data.room, data.activeUsers || []);
        sendUserListSync(data.room, true); // actualiza la UI local, no reenvía
    }
}
```

#### `localUsersIn(room)`

Devuelve un array con los usernames de los clientes **locales** conectados a una sala:

```js
function localUsersIn(room) {
    const names = [];
    wss.clients.forEach((client) => {
        if (!client.isServer && client.readyState === WebSocket.OPEN && client.currentRoom === room) {
            names.push(client.username);
        }
    });
    return names;
}
```

#### `sendUserListSync(room, fromServer)`

**Función clave de sincronización.** Calcula la lista de usuarios completa (locales + remotos) y la manda a los clientes. Luego propaga la lista *local* a los otros servidores.

```js
function sendUserListSync(room, fromServer = false) {
    const localUsernames = localUsersIn(room);           // usuarios de ESTE servidor
    const activeUsernames = [...localUsernames];

    // Agrega usuarios reportados por los otros servidores
    remoteUsers.forEach((rooms) => {
        activeUsernames.push(...(rooms.get(room) || []));
    });

    // Envía la lista combinada a los clientes locales de esta sala
    const payloadString = JSON.stringify({ type: 'userListUpdate', users: activeUsernames });
    wss.clients.forEach((client) => {
        if (!client.isServer && client.readyState === WebSocket.OPEN && client.currentRoom === room) {
            client.send(payloadString);
        }
    });

    // Si el trigger vino de un servidor remoto, no reenviar (evita loop)
    if (fromServer) return;

    // Propaga MIS usuarios locales a los otros servidores
    const peerMessage = JSON.stringify({
        action: 'user-list-sync', room, activeUsers: localUsernames, from: serverId
    });
    const sent = new Set();
    knownServers.forEach((peer) => {
        if (sent.has(peer.socket)) return;
        sent.add(peer.socket);
        if (peer.socket.readyState === WebSocket.OPEN) peer.socket.send(peerMessage);
    });
}
```

#### `sendLocalStateTo(socket)`

Cuando un servidor nuevo se une, le enviamos el estado actual (usuarios locales por sala):

```js
function sendLocalStateTo(socket) {
    const rooms = new Set();
    wss.clients.forEach((client) => {
        if (!client.isServer && client.currentRoom) rooms.add(client.currentRoom);
    });
    rooms.forEach((room) => {
        socket.send(JSON.stringify({
            action: 'user-list-sync', room, activeUsers: localUsersIn(room), from: serverId
        }));
    });
}
```

#### `dropPeerUsers(socket)`

Cuando un servidor se desconecta, elimina todos sus usuarios remotos y actualiza las listas:

```js
function dropPeerUsers(socket) {
    const peerId = socket.peerServerId; // ID del servidor caído (guardado antes en handlerServerMessage)
    if (!peerId || !remoteUsers.has(peerId)) return;
    const rooms = [...remoteUsers.get(peerId).keys()];
    remoteUsers.delete(peerId);
    rooms.forEach((room) => sendUserListSync(room, true)); // actualiza UI local, no reenvía
}
```

---

## 5. Cliente — `chat-client.html`

### 5.1 Interfaz visual (HTML + CSS)

La UI es una sola página HTML con estas secciones:

```
┌─────────────────────────────────────────────┐
│  💬 Our great chat service    [Connected]   │  ← chat-header
├─────────────────────────────────────────────┤
│  [ws://localhost:9000] [Connect]            │  ← server-address
│  [Username___] [# General ▼]               │  ← chat-setup
├──────────────────────────┬──────────────────┤
│                          │  ONLINE (2)      │
│   área de mensajes       │  • User_1234     │  ← chat-main-area
│   (chat-messages)        │  • User_5678     │  (chat-messages + user-panel)
│                          │                  │
├──────────────────────────┴──────────────────┤
│  [Type a message...]              [Send]    │  ← chat-input-area
└─────────────────────────────────────────────┘
```

**Clases CSS clave:**
- `.message.sent` → fondo azul, alineado a la derecha (mis mensajes)
- `.message.received` → fondo verde claro, alineado a la izquierda (mensajes ajenos)
- `.message.system` → fondo gris, centrado, en itálica (notificaciones del servidor)
- `.user-item` → cada ítem de la lista lateral de usuarios online

### 5.2 Lógica JavaScript del cliente

#### Variables de estado

```js
let socket;           // WebSocket activo
let socketURL = null; // URL del servidor al que está conectado
let currentRoom = 'general'; // sala actual
```

#### `connectChat(serverURL)` — función principal de conexión

```js
function connectChat(serverURL) {
    // Guard: si ya está conectado al mismo servidor, no hace nada
    if (socket && socketURL === serverURL &&
        (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
        return;
    }

    // Cierra el socket anterior si existe
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();

    socketURL = serverURL;
    const ws = new WebSocket(serverURL);
    socket = ws;

    ws.addEventListener('open', () => {
        if (socket !== ws) return; // descarta eventos de sockets viejos
        statusLabel.textContent = 'Connected';
        statusLabel.className = 'status connected';
        messageInput.disabled = false;
        sendBtn.disabled = false;
        joinRoom(roomSelect.value); // automáticamente se une a la sala seleccionada
    });

    ws.addEventListener('message', (event) => {
        if (socket !== ws) return;
        const data = JSON.parse(event.data);

        if (data.type === 'system') appendSystemMessage(data.text);
        else if (data.type === 'chat') appendChatMessage(data.username, data.text, data.timestamp, 'received');
        else if (data.type === 'userListUpdate') updateUserSidebar(data.users);
    });

    ws.addEventListener('close', () => {
        if (socket !== ws) return;
        // ... desactiva UI ...
        setTimeout(connect, 5000); // reconexión automática en 5 segundos
    });
}
```

> [!NOTE]
> El patrón `if (socket !== ws) return` es crucial: previene que eventos de un socket reemplazado afecten la UI. El nuevo socket se guarda en `socket`, y el viejo sigue siendo `ws` localmente.

#### `joinRoom(roomName)` — unirse a una sala

```js
function joinRoom(roomName) {
    currentRoom = roomName;
    chatMessages.innerHTML = ''; // limpia el historial visual
    appendSystemMessage(`You joined room: ${roomName}`);

    if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
            action: 'client-join',
            room: roomName,
            username: usernameInput.value.trim() || 'Anonymous'
        }));
    }
}
```

#### `sendMessage()` — enviar un mensaje

```js
function sendMessage() {
    const text = messageInput.value.trim();
    if (!text) return;

    const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const username = usernameInput.value.trim() || 'Anonymous';

    socket.send(JSON.stringify({
        action: 'message',
        room: currentRoom,
        username: username,
        text: text,
        timestamp: timestamp
    }));

    appendChatMessage(username, text, timestamp, 'sent'); // renderiza localmente (no espera al servidor)
    messageInput.value = '';
    messageInput.focus();
}
```

> [!NOTE]
> El cliente renderiza su propio mensaje inmediatamente (optimistic UI). El servidor reenvía el mensaje a los demás pero **no** al emisor original (`skipClient = ws`).

#### `updateUserSidebar(usersArray)` — actualizar panel de usuarios

```js
function updateUserSidebar(usersArray) {
    userList.innerHTML = ''; // limpia la lista anterior
    userPanelTitle.textContent = `Online (${usersArray.length})`;
    usersArray.forEach(username => {
        const li = document.createElement('li');
        li.className = 'user-item';
        li.textContent = username;
        userList.appendChild(li);
    });
}
```

#### Listeners de eventos UI

```js
sendBtn.addEventListener('click', sendMessage);
messageInput.addEventListener('keypress', (e) => { if (e.key === 'Enter') sendMessage(); });

// Cambio de sala → re-join
roomSelect.addEventListener('change', (e) => joinRoom(e.target.value));

// Cambio de username → re-join (el servidor actualiza las listas)
usernameInput.addEventListener('change', () => {
    if (socket && socket.readyState === WebSocket.OPEN) joinRoom(roomSelect.value);
});
```

---

## 6. Flujos de Comunicación Completos

### Flujo A: Usuario envía un mensaje (multi-servidor)

```mermaid
sequenceDiagram
    participant CA as Cliente A (en S1)
    participant S1 as Servidor S1
    participant S2 as Servidor S2
    participant CB as Cliente B (en S2)

    CA->>S1: { action:'message', room:'general', text:'Hola', username:'A', timestamp }
    S1->>CA: (skipClient: no reenvía)
    CA->>CA: renderiza mensaje como 'sent'
    S1->>CB: { type:'chat', username:'A', text:'Hola', timestamp } (broadcastToRoom local)
    S1->>S2: { action:'broadcast', room:'general', payload:{type:'chat',...} }
    S2->>CB: { type:'chat', username:'A', text:'Hola', timestamp }
    CB->>CB: renderiza mensaje como 'received'
```

### Flujo B: Usuario entra a una sala (sincronización de lista de usuarios)

```mermaid
sequenceDiagram
    participant CA as Cliente A
    participant S1 as Servidor S1
    participant S2 as Servidor S2
    participant CB as Cliente B (en S2, sala general)

    CA->>S1: { action:'client-join', room:'general', username:'A' }
    S1->>CB: { type:'system', text:'A entered the room.' } (via S2)
    S1->>CA: (no se manda el sistema a sí mismo)
    S1->>S1: sendUserListSync('general')
    S1->>CA: { type:'userListUpdate', users:['A', 'B'] }
    S1->>S2: { action:'user-list-sync', room:'general', activeUsers:['A'], from:'s1' }
    S2->>S2: actualiza remoteUsers['s1']['general'] = ['A']
    S2->>CB: { type:'userListUpdate', users:['B', 'A'] }
```

### Flujo C: Servidor nuevo se une a la red

```mermaid
sequenceDiagram
    participant S2 as S2 (nuevo)
    participant S1 as S1 (existente)

    S2->>S1: (abre conexión WebSocket)
    S2->>S1: { action:'server-join', url:'ws://IP:9001', serverId:'s2' }
    S1->>S1: registra S2 en knownServers
    S1->>S2: { response:'other-servers', other_servers:[] }
    S1->>S2: sendLocalStateTo → { action:'user-list-sync', from:'s1', room:'general', activeUsers:['X'] }
    S2->>S2: actualiza remoteUsers con los datos de S1
    S2->>S2: registra S1 en knownServers
```

---

## 7. Historial de Commits — Proceso de Desarrollo Paso a Paso

### Commit 1 — `9f4a030` · Initial commit
**Autor:** Matheosali · **Fecha:** 10/11/2026

**Qué se agregó:**
- `README.md` (vacío, solo el título)
- `chat-client.html` completo con toda la UI y la lógica de cliente
- `chat-server.js` versión inicial: **servidor de un solo nodo**

**Estado del servidor en este commit:**
```js
const wss = new WebSocketServer({ port: 9000 }); // puerto fijo, hardcodeado
```
Sin parámetros, sin conocimiento de otros servidores. Solo maneja:
- `client-join` → acceso a sala
- `message` → broadcast en la sala
- `close` → notificación de desconexión
- `sendUserListSync` → lista de usuarios *solo locales*

---

### Commit 2 — `83f2b30` · `feat: Inciso 2i) y 2ii) implementados`
**Autor:** SantiagoNazar06 · **Fecha:** 13/11/2026 09:01

**Qué cambió:**
- Puerto hardcodeado reemplazado por argumentos de línea de comando (`process.argv`)
- Validación de argumentos obligatorios con mensaje de ayuda
- `knownServers` Map declarado (con un bug: `let = knownServers = new Map` sin paréntesis)
- Bloque `if (knownServerURL)` con el protocolo `server-join` básico (pasos 1 y 2)
- En el handler de `wss.on('connection')`: manejo de `server-join` recibido (registro y respuesta con `other-servers`)
- Instalación de la dependencia `ws` y archivos de pnpm

**Propósito:** Implementar los incisos 2i (servidor configurable por argumentos) y 2ii (protocolo de descubrimiento de servidores).

---

### Commit 3 — `f7f3df7` · `feat: completar protocolo server-join (pasos 3 y 4)`
**Autor:** LicenciadoLacoste · **Fecha:** 13/11/2026 08:11

**Qué cambió:**
- Corregido el bug `let = knownServers` → `let knownServers`
- Cuando S2 recibe `other-servers`, en vez de mandar `server-join` a los adicionales, ahora manda `server-joined` (mensaje diferente, con distinta semántica)
- El registro en `knownServers` se mueve al handler `on('open')` (antes era inmediato)
- Se marca `extraConn.isServer = true` en el `open` handler
- Se agrega handler para `server-joined` en `wss.on('connection')`: S3 registra a S2

**Propósito:** Completar el handshake multi-servidor. La distinción `server-join` vs `server-joined` permite saber si alguien *se está presentando por primera vez* (y necesita la lista de servidores) o si *solo se anuncia* porque fue referido.

---

### Commit 4 — `5dee88f` · `fix: duplicated connection (no resolved)`
**Autor:** no resuelto · **Fecha:** 13/11/2026

**Estado:** Commit de trabajo en progreso. Este commit documenta que se detectó el problema de **sockets duplicados** pero no se había resuelto aún. El nombre del commit refleja la honestidad del desarrollador.

---

### Commit 5 — `5c7b9bf` · `fix: duplicated sockets (solved)`
**Autor:** no detallado · **Fecha:** 13/11/2026

**Qué cambió:**
- No hubo cambios en `chat-server.js` (el diff está vacío). El problema se resolvió en este commit de forma indirecta o el fix estaba mezclado con el siguiente commit.

---

### Commit 6 — `f7e209a` · `feat: broadcast a otro servidores y handler`
**Autor:** SantiagoNazar06 · **Fecha:** 13/11/2026 20:13

**Qué cambió:**
- Se agrega `const { Server } = require('ws')` (import redundante, pero no rompe nada)
- `new Map` → `new Map()` (fix menor de sintaxis)
- Se agregan listeners a `extraConn`: `.on('message')`, `.on('error')`, `.on('close')`
- `conn.on('close')` agrega limpieza de `knownServers`
- En `wss.on('connection')`: se marca `ws.isServer = true`, `ws.serverId` al recibir `server-join`
- **Nueva función `handlerServerMessage(data)`** que procesa `broadcast` recibido de peer servidores
- `broadcastToRoom` se expande con:
  - `fromServer` flag para evitar loops
  - Filtro `!client.isServer` para no enviar a sockets de servidor
  - Reenvío del mensaje a todos los `knownServers` (el fan-out inter-servidor)
- Deduplicación con `Set sent` al iterar `knownServers`

**Propósito:** Implementar la propagación real de mensajes entre servidores. Hasta este punto los servidores se conocían entre sí pero los mensajes de chat no viajaban entre ellos.

---

### Commit 7 — `b4e2357` · `feat: sendUserListSync y Readme terminados`
**Autor:** Matheosali · **Fecha:** 13/11/2026 18:27

**Qué cambió (en `chat-server.js`):**
- **`remoteUsers` Map** declarado: estructura para guardar usuarios de servidores remotos
- `handlerServerMessage` recibe ahora `socket` como parámetro (antes no lo tenía)
- Se agrega manejo de `user-list-sync` en `handlerServerMessage`: guarda los usuarios del servidor remoto en `remoteUsers`
- **Nueva función `localUsersIn(room)`**: extrae solo usuarios locales (no servers)
- **Nueva función `sendLocalStateTo(socket)`**: manda el estado actual al servidor recién conectado
- **Nueva función `dropPeerUsers(socket)`**: limpia usuarios de un servidor caído
- `sendUserListSync` completamente reescrita:
  - Ahora combina usuarios locales + remotos
  - Filtra `!client.isServer` para no enviar a sockets de servidor
  - Propaga los usuarios locales a los otros servidores (fan-out)
  - Flag `fromServer` para evitar loop de sincronizaciones
- `sendLocalStateTo` llamada en los handlers de `server-join` y `server-joined`
- `dropPeerUsers` llamada en los `close` handlers
- Handler `close` en `wss.on('connection')` diferencia entre cierre de servidor y de cliente

**Propósito:** Implementar la sincronización distribuida de la lista de usuarios online. Antes cada servidor solo mostraba sus propios clientes; ahora todos ven a todos.

---

### Commit 8 — `318472e` · `fix: Guía de prueba para la ejecución`
**Autor:** SantiagoNazar06 · **Fecha:** 15/11/2026

**Qué cambió:** Solo el `README.md`. Se agregó una guía detallada de 64 líneas con instrucciones paso a paso para ejecutar y probar el sistema con múltiples servidores.

---

## 8. Ingeniería Inversa — Por Qué Se Hizo Cada Cambio

| Decisión de diseño | Razonamiento probable |
|---|---|
| **Dos mensajes distintos: `server-join` vs `server-joined`** | `server-join` lo usa el recién llegado que necesita recibir la lista de pares. `server-joined` lo usa para presentarse ante los demás sin volver a pedir la lista (evita recursividad). |
| **`knownServers` como Map (clave: ID o URL)** | Permite buscar rápido si ya conocemos a un servidor antes de conectarnos, evitando conexiones duplicadas. |
| **`Set sent` en `broadcastToRoom` y `sendUserListSync`** | Si un servidor está registrado con dos claves (ID y URL), el socket es el mismo. Sin deduplicación se enviaría el mensaje dos veces al mismo peer. |
| **Flag `fromServer` en broadcast y userListSync** | Sin este flag, cuando S1 manda un broadcast a S2, S2 lo reenviaría a S1, que lo reenviaría a S2... loop infinito. |
| **`ws.isServer = true` en el socket** | Node.js en WebSocket usa el mismo objeto `ws` para todos los tipos de conexión. Este flag personalizado es el mecanismo para distinguir en runtime si el socket pertenece a un cliente o a un servidor par. |
| **`socket.peerServerId` asignado en `handlerServerMessage`** | Cuando el socket se cierra, necesitamos saber qué servidor era para limpiar `remoteUsers`. Este campo lo recordamos en el momento que recibimos su primer `user-list-sync`. |
| **`sendLocalStateTo` al conectar un nuevo servidor** | Sin esto, el servidor nuevo no sabría qué usuarios ya están conectados. Es la sincronización inicial del estado. |
| **Reconexión automática en el cliente (setTimeout 5s)** | Resiliencia ante desconexiones temporales. El usuario no tiene que hacer nada manualmente. |
| **El cliente renderiza su propio mensaje sin esperar al servidor** | Latencia percibida mínima (optimistic UI). Si el servidor fallara, el mensaje igual se mostró localmente. |
| **`if (socket !== ws) return` en los listeners del cliente** | Patrón de cancelación de stale closures. Cuando se reemplaza el socket, los listeners viejos siguen activos un momento. Este guard los neutraliza. |

---

## 9. Resumen de Estructuras de Datos Clave

### `knownServers` (Map en el servidor)
```
Clave: ID del servidor o URL
Valor: { socket: WebSocket, url: string }

Ejemplo:
  "s2" → { socket: <WS>, url: "ws://192.168.1.10:9001" }
  "ws://192.168.1.10:9001" → { socket: <WS>, url: "ws://192.168.1.10:9001" }
```

### `remoteUsers` (Map anidado en el servidor)
```
Clave nivel 1: serverId del servidor remoto
Valor nivel 1: Map
  Clave nivel 2: nombre de la sala
  Valor nivel 2: array de usernames

Ejemplo:
  "s2" → Map {
    "general" → ["Alice", "Bob"],
    "gaming"  → ["Charlie"]
  }
```

### Propiedades dinámicas en sockets WebSocket
```
ws.currentRoom  → string | null  — sala actual del cliente
ws.username     → string         — nombre del cliente
ws.isServer     → boolean        — true si es un servidor par
ws.serverId     → string         — ID del servidor par
ws.serverUrl    → string         — URL del servidor par
ws.peerServerId → string         — ID asociado al primer user-list-sync recibido
```

---

## 10. Preguntas Frecuentes en Defensas

**¿Por qué WebSocket y no HTTP?**
HTTP es request-response: el servidor no puede mandar datos al cliente sin que el cliente pregunte. WebSocket es full-duplex y persistente: el servidor puede mandar mensajes en cualquier momento. Perfecto para un chat en tiempo real.

**¿Qué pasa si dos servidores intentan conectarse mutuamente al mismo tiempo?**
Pueden terminar con dos conexiones entre ellos. El guard `if (!knownServers.has(targetUrl))` evita la mayoría de los casos, pero es una condición de carrera potencial. En la práctica, el primer servidor en establecer la conexión la registra y el segundo la descarta.

**¿Qué pasa si un servidor se cae?**
El evento `close` dispara `dropPeerUsers`, que borra los usuarios remotos de ese servidor del `remoteUsers` Map. Luego llama a `sendUserListSync` para actualizar la UI de los clientes locales.

**¿Los mensajes se persisten?**
No. Todo es en memoria. Si un cliente se conecta tarde, no ve los mensajes anteriores.

**¿Escala a N servidores?**
Sí, teóricamente. Cada servidor se conecta a todos los demás (topología full-mesh). Pero el overhead crece con O(N²) conexiones. Para escala real se usaría un message broker (ej: Redis Pub/Sub).

**¿Por qué `skipClient` en `broadcastToRoom`?**
Porque cuando el cliente envía un mensaje, el servidor lo reenvía a todos *menos a él mismo* (ya que el cliente lo renderizó inmediatamente localmente). Sin esto, el emisor vería su mensaje duplicado.
