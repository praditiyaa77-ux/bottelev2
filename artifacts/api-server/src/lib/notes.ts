import fs from "fs";
import path from "path";

const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), ".data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const FILE = path.join(DATA_DIR, ".notes.json");

export interface Note {
  id: number;
  text: string;
  created: number;
}

function load(): Note[] {
  try { return JSON.parse(fs.readFileSync(FILE, "utf-8")); } catch { return []; }
}
function save(data: Note[]) {
  fs.writeFileSync(FILE, JSON.stringify(data, null, 2));
}

export function addNote(text: string): Note {
  const list = load();
  const id = list.length > 0 ? Math.max(...list.map((n) => n.id)) + 1 : 1;
  const note: Note = { id, text, created: Date.now() };
  list.push(note);
  save(list);
  return note;
}

export function listNotes(): Note[] {
  return load();
}

export function deleteNote(id: number): boolean {
  const list = load();
  const next = list.filter((n) => n.id !== id);
  if (next.length === list.length) return false;
  save(next);
  return true;
}

export function clearNotes(): number {
  const count = load().length;
  save([]);
  return count;
}
