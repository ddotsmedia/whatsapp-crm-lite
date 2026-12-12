import { Inject, Logger } from "@nestjs/common";
import { ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit, SubscribeMessage, WebSocketGateway, WebSocketServer } from "@nestjs/websockets";
import type { Server, Socket } from "socket.io";
import { ENV } from "./env.provider.js";
import { currentUser } from "../auth.js";
import { bus } from "./events.js";

/** Pushes "inbox changed" events to signed-in browsers so the inbox updates instantly. */
@WebSocketGateway({ path: "/realtime" })
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  /** socket id -> who is looking at which conversation (to avoid two agents replying at once) */
  private viewing = new Map<string, { email: string; contact: number | null }>();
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
    this.viewing.set(s.id, { email: user.email, contact: null });
    s.emit("presence", this.presence());
    this.log.debug(`connected ${user.email}`);
  }
  handleDisconnect(s: Socket) { if (this.viewing.delete(s.id)) this.server.to("team").emit("presence", this.presence()); }
  @SubscribeMessage("viewing")
  onViewing(@ConnectedSocket() s: Socket, @MessageBody() contact: unknown) {
    const v = this.viewing.get(s.id); if (!v) return;
    v.contact = Number(contact) || null;
    this.server.to("team").emit("presence", this.presence());
  }
  private presence() {
    const out: Record<number, string[]> = {};
    for (const { email, contact } of this.viewing.values()) if (contact) (out[contact] ??= []).includes(email) || out[contact].push(email);
    return out;
  }
}
