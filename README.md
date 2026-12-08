# TP 1 2026: Chat distribuido

Protocolos usados en la aplicación de chat: formato de los mensajes y diagramas de secuencia.

## Protocolo de comunicación

Toda la comunicación de la aplicación utiliza el protocolo **WebSocket** (URLs `ws://<ip>:<puerto>`), tanto entre cliente y servidor como entre servidores. WebSocket funciona sobre TCP y mantiene una conexión persistente y bidireccional, por lo que el servidor puede enviar mensajes a los clientes sin que estos los soliciten.

Sobre cada conexión WebSocket se intercambian mensajes de texto con objetos **JSON**, cuyo formato se describe en las secciones siguientes.

## Protocolo cliente-servidor

### Formato de mensajes

**Cliente → Servidor**

| Mensaje | Formato | Cuándo se envía |
|---|---|---|
| `client-join` | `{ action: 'client-join', room: <room>, username: <username> }` | Al conectarse y cada vez que el usuario cambia de sala. |
| `message` | `{ action: 'message', room: <room>, username: <username>, text: <text>, timestamp: <hh:mm> }` | Al enviar un mensaje de chat. |

**Servidor → Cliente**

| Mensaje | Formato | Destinatarios |
|---|---|---|
| `system` | `{ type: 'system', text: <text> }` | Usuarios de la sala afectada. |
| `chat` | `{ type: 'chat', username: <username>, text: <text>, timestamp: <hh:mm> }` | Usuarios de la sala, excepto el emisor. |
| `userListUpdate` | `{ type: 'userListUpdate', users: [<username>, ...] }` | Todos los usuarios de la sala. |

Textos de los mensajes `system`:

- `<username> entered the room.`
- `<username> changed rooms.`
- `<username> disconnected from chat.`

## Instalación y ejecución

### Requisitos

- Node.js
- Un navegador web (para abrir `chat.html`)

### Instalar dependencias

```bash
pnpm init 
pnpm install ws
```

### Ejecutar un servidor (forma general)

```bash
node chat-server.js <serverId> <puerto> [<knownServerURL>|none] [<ip>]
```

| Parámetro | Descripción |
|---|---|
| `serverId` | Nombre único del servidor (ej.: `s1`, `s2`) |
| `puerto` | Puerto en el que escucha el servidor (ej.: `9000`) |
| `knownServerURL` | URL de un servidor ya activo al cual unirse (`ws://ip:puerto`), o `none` si es el primer servidor |
| `ip` | IP propia que se informa a los demás servidores (opcional, por defecto `127.0.0.1`) |

Si se omiten `serverId` o `puerto`, el programa muestra el modo de uso y termina.

### Ejemplos de ejecución

**Servidor 1 (primer servidor, sin servidor conocido):**

```bash
node chat-server.js s1 9000 none 192.168.1.5
```

**Servidor 2 (se une a S1):**

```bash
node chat-server.js s2 9001 ws://192.168.1.5:9000 192.168.1.10
```

**Servidor 3 (se une a S1 y descubre a S2 automáticamente):**

```bash
node chat-server.js s3 9002 ws://192.168.1.5:9000 192.168.1.15
```

> Para probar todo en una sola máquina, usar `127.0.0.1` como IP y puertos distintos:
>
> ```bash
> node chat-server.js s1 9000 none
> node chat-server.js s2 9001 ws://127.0.0.1:9000
> node chat-server.js s3 9002 ws://127.0.0.1:9000
> ```

### Ejecutar el cliente

1. Abrir `chat.html` en el navegador (se pueden abrir varias pestañas).
2. En *Server address* escribir la URL de un servidor (ej.: `ws://localhost:9000`) y presionar **Connect**.
3. Elegir un nombre de usuario y una sala.
4. Para probar la comunicación entre servidores, conectar cada pestaña a un servidor distinto (`9000`, `9001`, `9002`) y entrar a la misma sala.

### Diagramas de secuencia

En los diagramas, **Sala** representa a los usuarios conectados a esa sala.

#### 1. Conexión e ingreso a una sala

```mermaid
sequenceDiagram
    participant C as Cliente
    participant S as Servidor
    participant R as Sala
    C->>S: client-join (room, username)
    S-->>R: system "entered the room"
    S-->>R: userListUpdate (users)
```

El aviso `system` no se envía al usuario que ingresa; `userListUpdate` sí.

#### 2. Envío de un mensaje

```mermaid
sequenceDiagram
    participant C as Cliente
    participant S as Servidor
    participant R as Sala
    C->>S: message (room, username, text, timestamp)
    S-->>R: chat (username, text, timestamp)
```

El emisor no recibe el mensaje de vuelta: lo muestra localmente.

#### 3. Cambio de sala

```mermaid
sequenceDiagram
    participant C as Cliente
    participant S as Servidor
    participant N as Sala nueva
    participant A as Sala anterior
    C->>S: client-join (nueva sala)
    S-->>N: system "entered the room"
    S-->>N: userListUpdate
    S-->>A: system "changed rooms"
    S-->>A: userListUpdate
```

#### 4. Desconexión

```mermaid
sequenceDiagram
    participant C as Cliente
    participant S as Servidor
    participant R as Sala
    C--xS: conexión cerrada
    S-->>R: system "disconnected from chat"
    S-->>R: userListUpdate
    C->>S: (a los 5 s) reconexión + client-join
```

## Protocolo servidor-servidor

Cada servidor mantiene una conexión WebSocket con cada uno de los demás. Los sockets que conectan con otro servidor se marcan con `isServer = true` para distinguirlos de los sockets de clientes.

### Formato de mensajes

| Mensaje | Formato | Sentido |
|---|---|---|
| `server-join` | `{ action: 'server-join', url: <new-server-url>, serverId: <id> }` | Servidor nuevo → servidor conocido. |
| `other-servers` | `{ response: 'other-servers', other_servers: [<server_url>, ...] }` | Servidor conocido → servidor nuevo. |
| `server-joined` | `{ action: 'server-joined', name: <new-server-url> }` | Servidor nuevo → cada servidor de la lista. |
| `broadcast` | `{ action: 'broadcast', room: <room>, payload: <mensaje> }` | Servidor de origen → demás servidores. |
| `user-list-sync` | `{ action: 'user-list-sync', room: <room>, activeUsers: [<username>, ...], from: <serverId> }` | Servidor de origen → demás servidores. |

Notas:

- `<new-server-url>` tiene la forma `ws://<ip>:<puerto>`.
- `serverId` en `server-join` es un campo adicional y opcional: si no viene, se usa la URL como identificador.
- `payload` en `broadcast` es el mensaje `system` o `chat` tal como se entrega a los clientes.
- `activeUsers` contiene solo los usuarios conectados al servidor que envía, y `from` identifica a ese servidor.

### Diagramas de secuencia

#### 5. Ingreso de un servidor a la red (`server-join`)

```mermaid
sequenceDiagram
    participant N as Servidor nuevo
    participant K as Servidor conocido
    participant O as Otro servidor
    N->>K: server-join (url, serverId)
    Note over K: registra al servidor nuevo
    K-->>N: other-servers (other_servers)
    K-->>N: user-list-sync (una por sala con usuarios)
    Note over N: registra al servidor conocido
    N->>O: server-joined (name)
    Note over N: registra al otro servidor
    Note over O: registra al servidor nuevo
    O-->>N: user-list-sync (una por sala con usuarios)
```

El paso `server-joined` se repite con cada URL recibida en `other_servers`. Al terminar, todos los servidores están conectados entre sí. Los `user-list-sync` iniciales le dan al servidor nuevo los usuarios que ya estaban conectados.

#### 6. Mensaje entre usuarios de distintos servidores

```mermaid
sequenceDiagram
    participant C as Cliente
    participant S1 as Servidor 1
    participant R1 as Sala (usuarios en S1)
    participant S2 as Servidor 2
    participant R2 as Sala (usuarios en S2)
    C->>S1: message (room, username, text, timestamp)
    S1-->>R1: chat (username, text, timestamp)
    S1->>S2: broadcast (room, payload)
    S2-->>R2: chat (username, text, timestamp)
```

`broadcastToRoom` entrega el mensaje a los clientes locales de la sala y lo reenvía a los demás servidores dentro de un `broadcast`. El servidor que lo recibe lo entrega solo a sus clientes locales y no lo vuelve a reenviar, lo que evita ciclos. Los mensajes `system` viajan de la misma forma.

#### 7. Sincronización de la lista de usuarios

```mermaid
sequenceDiagram
    participant C as Cliente
    participant S1 as Servidor 1
    participant R1 as Sala (usuarios en S1)
    participant S2 as Servidor 2
    participant R2 as Sala (usuarios en S2)
    C->>S1: client-join (room, username)
    S1-->>R1: userListUpdate (locales + remotos)
    S1->>S2: user-list-sync (room, activeUsers, from)
    Note over S2: guarda los usuarios de S1 en esa sala
    S2-->>R2: userListUpdate (locales + remotos)
```

Cada servidor guarda, por cada servidor remoto y por sala, la última lista recibida. La lista que ven los clientes es la unión de los usuarios locales y los remotos. `sendUserListSync(room)` se ejecuta cuando un usuario ingresa a una sala, cambia de sala o se desconecta. Un `user-list-sync` recibido no se reenvía.

#### 8. Caída de un servidor

```mermaid
sequenceDiagram
    participant S2 as Servidor 2
    participant S1 as Servidor 1
    participant R1 as Sala (usuarios en S1)
    S2--xS1: conexión cerrada
    Note over S1: olvida a S2 y a sus usuarios
    S1-->>R1: userListUpdate (sin los usuarios de S2)
```

Los clientes del servidor caído intentan reconectarse cada 5 s (diagrama 4).
