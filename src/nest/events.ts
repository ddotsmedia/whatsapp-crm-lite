import { EventEmitter } from "node:events";
/** In-process bus: business logic publishes, the WebSocket gateway pushes to browsers. */
export const bus = new EventEmitter();
bus.setMaxListeners(50);
