import { Inject, Logger } from "@nestjs/common";
import { OnGatewayConnection, OnGatewayInit, WebSocketGateway, WebSocketServer } from "@nestjs/websockets";
import type { Server, Socket } from "socket.io";
import { ENV } from "./env.provider.js";
import { currentUser } from "../auth.js";
import { bus } from "./events.js";

/** Pushes "inbox changed" events to signed-in browsers so the inbox updates instantly. */
@WebSocketGateway({ path: "/realtime" })
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection {
  @WebSocketServer() server!: Server;
  private log = new Logger("Realtime");
  constructor(@Inject(ENV) private env: any) {}
  afterInit() {
    let t: NodeJS.Timeout | null = null; // coalesce bursts
    bus.on("inbox", (e) => { if (t) return; t = setTimeout(() => { t = null; this.server.to("team").emit("inbox", e); }, 300); });
  }
  async handleConnection(s: Socket) {
    const req = new Request("http://local/", { headers: { cookie: s.handshake.headers.cookie ?? "" } });
    const user = await currentUser(req, this.env);
    if (!user) { s.disconnect(true); return; }
    s.join("team");
    this.log.debug(`connected ${user.email}`);
  }
}
