const { Server } = require('ws');
const { WebSocketServer, WebSocket } = require('ws');

// const wss = new WebSocketServer({ port: 9000 });

const serverId = process.argv[2];
const myPort = process.argv[3];
const knownServerURL = process.argv[4] === 'none' ? null : process.argv[4];
const myIp = process.argv[5] || '127.0.0.1';

if (!serverId || !myPort) {
  console.error('Error. Uso: node chat-server.js <serverId> <puerto> [<knownServerURL>|none] [<ip>]');
  console.error('Ejemplo S1: node chat-server.js s1 9000 none 192.168.1.5');
  console.error('Ejemplo S2: node chat-server.js s2 9001 ws://192.168.1.5:9000 192.168.1.10');
  process.exit(1);
}

const wss = new WebSocketServer({ port: parseInt(myPort) });
console.log(`JSON Multi-Room Server with User Tracking running on port ${myPort}`);

// Servidores
// Tiene la forma id_servidor : {url, socket} 
let knownServers = new Map();

if (knownServerURL) {
  console.log(`Tratando de acceder mediante ${knownServerURL}`)

  const conn = new WebSocket(knownServerURL)

  // Se abre la conexión
  conn.on('open', () => {
    console.log("conectado al servidor existente")

    const myURL = `ws://${myIp}:${myPort}`

    const joinMessage = {
      action: 'server-join',
      url: myURL,
      serverId: serverId
    }

    conn.send(JSON.stringify(joinMessage));
  })

  conn.on('message', (rawData) => {
    try {
      const data = JSON.parse(rawData);

      if (data.response === 'other-servers') {
        console.log(`[${serverId}] Recibí la lista de otros servidores:`, data.other_servers);

        knownServers.set(knownServerURL, {
          socket: conn,
          url: knownServerURL
        });

        // Conexión a los otros servidores
        data.other_servers.forEach(targetUrl => {
          if (!knownServers.has(targetUrl)) {
            const extraConn = new WebSocket(targetUrl);

            extraConn.on('open', () => {
              extraConn.isServer = true;
              extraConn.serverUrl = targetUrl;

              knownServers.set(targetUrl, {
                socket: extraConn,
                url: targetUrl
              });

              extraConn.send(JSON.stringify({
                action: 'server-joined',
                name: `ws://${myIp}:${myPort}`
              }));
            });

            extraConn.on('message', (rawData) => {
              try {
                handlerServerMessage(JSON.parse(rawData), extraConn);
              } catch (e) {
                console.error(`[${serverId}] Error parseando mensaje de ${targetUrl}`, e);
              }
            });

            extraConn.on('error', (err) => {
              console.error(`[${serverId}] Error de conexión con ${targetUrl}:`, err.code || err.message);
            });

            extraConn.on('close', () => {
              knownServers.delete(targetUrl);
              dropPeerUsers(extraConn);
              console.log(`[${serverId}] Conexión con ${targetUrl} cerrada`);
            });
          }
        });
      }
      handlerServerMessage(data, conn)
    } catch (e) {
      console.error("Error parseando respuesta", e);
    }
  });

  conn.on('error', (err) => {
    console.error(err.code)
  })

  conn.on('close', () => {
    knownServers.delete(knownServerURL);
    dropPeerUsers(conn);
    console.log(`[${serverId}] Conexión con ${knownServerURL} cerrada`);
  })
}

wss.on('connection', (ws, request) => {
  ws.currentRoom = null;
  ws.username = 'Anonymous';

  ws.on('message', (rawData) => {
    try {
      const data = JSON.parse(rawData);

      // Solo los sockets de servidor pueden mandar mensajes de relay
      if (ws.isServer) handlerServerMessage(data, ws);

      // Scenario server join
      if (data.action === 'server-join') {

        const remoteId = data.serverId || data.url;

        // Marcar el socket entrante como servidor
        ws.isServer = true;
        ws.serverId = remoteId;
        ws.serverUrl = data.url;

        knownServers.set(remoteId, {
          socket: ws,
          url: data.url
        });

        console.log(`[${serverId}] Nuevo servidor registrado: [${remoteId}] -> ${data.url}`);

        //URL de los demas servidores
        const otherServerUrls = [];
        knownServers.forEach((info, id) => {
          if (id !== remoteId) {
            otherServerUrls.push(info.url);
          }
        });

        const responseMsg = {
          response: 'other-servers',
          other_servers: otherServerUrls
        };

        ws.send(JSON.stringify(responseMsg));
        sendLocalStateTo(ws);
      }

      if (data.action === "server-joined") {
        ws.isServer = true;
        ws.serverUrl = data.name;

        knownServers.set(data.name, {
          socket: ws,
          url: data.name
        });

        console.log(`[${serverId}] Servidor registrado vía server-joined: ${data.name}`);
        sendLocalStateTo(ws);
      }

      // Scenario A: Client changing or opening room bindings -> El usuario selecciona una sala (menu desplegable)
      if (data.action === 'client-join') {
        const previousRoom = ws.currentRoom;

        ws.currentRoom = data.room;
        ws.username = data.username;

        // Notify users in the new room
        broadcastToRoom(ws.currentRoom, {
          type: 'system',
          text: `${ws.username} entered the room.`
        }, ws);

        // Refresh active user lists for the new room
        sendUserListSync(ws.currentRoom);

        // If they left an older room, update that room's remaining list
        if (previousRoom && previousRoom !== ws.currentRoom) {
          broadcastToRoom(previousRoom, {
            type: 'system',
            text: `${ws.username} changed rooms.`
          });
          sendUserListSync(previousRoom);
        }
      }

      // Scenario B: Routing text chats -> El usuario envia un mensaje por un canal 
      if (data.action === 'message') {
        broadcastToRoom(data.room, {
          type: 'chat',
          username: data.username,
          text: data.text,
          timestamp: data.timestamp
        }, ws);
      }

    } catch (e) {
      console.error("Payload compilation parse exception", e);
    }
  });

  // Structural cleanup cycle on network thread destruction
  ws.on('close', () => {
    // Si el que se cerró es un servidor, se lo olvida junto con sus usuarios
    if (ws.isServer) {
      knownServers.forEach((peer, id) => { if (peer.socket === ws) knownServers.delete(id); });
      dropPeerUsers(ws);
      return;
    }
    const exitedRoom = ws.currentRoom;
    if (exitedRoom) {
      broadcastToRoom(exitedRoom, {
        type: 'system',
        text: `${ws.username} disconnected from chat.`
      });
      // Recalculate room structure down one client
      sendUserListSync(exitedRoom);
    }
  });
});

// Broadcast regular system payload data out
function broadcastToRoom(room, payloadObj, skipClient = null, fromServer = false) {
  const outboundString = JSON.stringify(payloadObj);
  wss.clients.forEach((client) => {
    if (client !== skipClient && !client.isServer &&
      client.readyState === WebSocket.OPEN && client.currentRoom === room) {
      client.send(outboundString);
    }
  });

  // Un mensaje que viene de otro servidor no se reenvía (evita loops)
  if (fromServer) return;

  // Envia a los demás servidores, sin duplicar sockets
  const peerMessage = JSON.stringify({ action: 'broadcast', room, payload: payloadObj });
  const sent = new Set();
  knownServers.forEach((peer) => {
    if (sent.has(peer.socket)) return;
    sent.add(peer.socket);
    if (peer.socket.readyState === WebSocket.OPEN) {
      peer.socket.send(peerMessage);
    }
  });
}

// Usuarios conectados a OTROS servidores: serverId remoto -> (room -> [usernames])
const remoteUsers = new Map();

function handlerServerMessage(data, socket) {
  if (data.action === 'broadcast' && data.room) {
    broadcastToRoom(data.room, data.payload, null, true)
  }

  if (data.action === 'user-list-sync' && data.room && data.from) {
    // Recuerda de qué servidor es este socket, para limpiar si se cae
    if (socket) socket.peerServerId = data.from;
    if (!remoteUsers.has(data.from)) remoteUsers.set(data.from, new Map());
    remoteUsers.get(data.from).set(data.room, data.activeUsers || []);
    sendUserListSync(data.room, true)
  }
}

// Usuarios de una sala conectados a ESTE servidor
function localUsersIn(room) {
  const names = [];
  wss.clients.forEach((client) => {
    if (!client.isServer && client.readyState === WebSocket.OPEN && client.currentRoom === room) {
      names.push(client.username);
    }
  });
  return names;
}

// Le manda a un servidor recién conectado los usuarios locales de todas las salas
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

// Si se cae un servidor, sus usuarios dejan de estar online
function dropPeerUsers(socket) {
  const peerId = socket.peerServerId;
  if (!peerId || !remoteUsers.has(peerId)) return;
  const rooms = [...remoteUsers.get(peerId).keys()];
  remoteUsers.delete(peerId);
  rooms.forEach((room) => sendUserListSync(room, true));
}

// El html lee para poder ver los usuarios onlines
// Lista = usuarios locales + los que informaron los demás servidores
function sendUserListSync(room, fromServer = false) {
  const localUsernames = localUsersIn(room);
  const activeUsernames = [...localUsernames];
  remoteUsers.forEach((rooms) => {
    activeUsernames.push(...(rooms.get(room) || []));
  });

  const payloadString = JSON.stringify({
    type: 'userListUpdate',
    users: activeUsernames
  });

  wss.clients.forEach((client) => {
    if (!client.isServer && client.readyState === WebSocket.OPEN && client.currentRoom === room) {
      client.send(payloadString);
    }
  });

  // Un sync que viene de otro servidor no se reenvía (evita loops)
  if (fromServer) return;

  // Envia MIS usuarios locales a los demás servidores, sin duplicar sockets
  const peerMessage = JSON.stringify({
    action: 'user-list-sync', room, activeUsers: localUsernames, from: serverId
  });
  const sent = new Set();
  knownServers.forEach((peer) => {
    if (sent.has(peer.socket)) return;
    sent.add(peer.socket);
    if (peer.socket.readyState === WebSocket.OPEN) {
      peer.socket.send(peerMessage);
    }
  });
}
