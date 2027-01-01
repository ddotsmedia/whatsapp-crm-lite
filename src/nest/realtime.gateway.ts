import { Inject, Logger } from "@nestjs/common";
import { ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit, SubscribeMessage, WebSocketGateway, WebSocketServer } from "@nestjs/websockets";
import type { Server, Socket } from "socket.io";
import { ENV } from "./env.provider.js";
import { currentUser } from "../auth.js";
import { bus } from "./events.js";
import { cookieSlug, currentSlug, workspaceEnv } from "../workspaces.js";

/** Pushes "inbox changed" events to signed-in browsers so the inbox updates instantly. */
@WebSocketGateway({ path: "/realtime" })
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  /** socket id -> who is looking at which conversation (to avoid two agents replying at once) */
  private viewing = new Map<string, { email: string; contact: number | null; room: string }>();
  @WebSocketServer() server!: Server;
  private log = new Logger("Realtime");
  constructor(@Inject(ENV) private env: any) {}
  afterInit() {
    const timers = new Map<string, NodeJS.Timeout>(); // coalesce bursts, per workspace (the emitter's workspace is the current one)
    bus.on("call", (e) => this.server.to("team:" + currentSlug()).emit("call", e));
    bus.on("inbox", (e) => { const room = "team:" + currentSlug(); if (timers.has(room)) return; timers.set(room, setTimeout(() => { timers.delete(room); this.server.to(room).emit("inbox", e); }, 300)); });
  }
  async handleConnection(s: Socket) {
    const req = new Request("http://local/", { headers: { cookie: s.handshake.headers.cookie ?? "" } });
    const slug = cookieSlug(s.handshake.headers.cookie), env = (slug && (await workspaceEnv(slug))) || this.env;
    const user = await currentUser(req, env);
    if (!user) { s.disconnect(true); return; }
    const room = "team:" + (slug && env !== this.env ? slug : "");
    s.join(room);
    // A disabled or expired account loses its live connection too.
    const check = setInterval(async () => { if (!(await currentUser(req, env).catch(() => null))) s.disconnect(true); }, 60_000);
    s.on("disconnect", () => clearInterval(check));
    this.viewing.set(s.id, { email: user.email, contact: null, room });
    s.emit("presence", this.presence(room));
    this.log.debug(`connected ${user.email}`);
  }
  handleDisconnect(s: Socket) { const v = this.viewing.get(s.id); if (v && this.viewing.delete(s.id)) this.server.to(v.room).emit("presence", this.presence(v.room)); }
  @SubscribeMessage("viewing")
  onViewing(@ConnectedSocket() s: Socket, @MessageBody() contact: unknown) {
    const v = this.viewing.get(s.id); if (!v) return;
    v.contact = Number(contact) || null;
    this.server.to(v.room).emit("presence", this.presence(v.room));
  }
  private presence(room: string) {
    const out: Record<number, string[]> = {};
    for (const { email, contact, room: r } of this.viewing.values()) if (contact && r === room) (out[contact] ??= []).includes(email) || out[contact].push(email);
    return out;
  }
}
