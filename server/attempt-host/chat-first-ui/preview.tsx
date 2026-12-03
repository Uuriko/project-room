import { createRoot } from "react-dom/client";
import { AuthenticatedRoom } from "./AuthenticatedRoom";
import "./shell.css";

const rooms = new URLSearchParams(location.search).getAll("room");
const roomId = rooms.length === 1 && rooms[0];

createRoot(document.getElementById("root")!).render(roomId ? <AuthenticatedRoom roomId={roomId} />
  : <main className="room-chat room-authenticated-request"><h1>Project Room</h1><a href="/">Choose a room</a></main>);
