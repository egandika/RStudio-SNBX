import { openDB, type DBSchema } from "idb";
import { DataModel } from "../runtime/instance";
import {
  deserializeProject,
  serializeProject,
  type ProjectDocument,
} from "./serialization";
interface StudioDb extends DBSchema {
  projects: { key: string; value: ProjectDocument };
}
function database() {
  return openDB<StudioDb>("rstudio-sbox", 1, {
    upgrade(db) {
      db.createObjectStore("projects");
    },
    blocked() {
      console.warn("Close other Studio tabs to upgrade the project database.");
    },
  });
}
/** One explicit save slot, committed atomically. No localStorage or runtime handles. */
export async function saveProjectToIDB(
  gameTree: DataModel | { game: DataModel },
): Promise<void> {
  const document = serializeProject(
    gameTree instanceof DataModel ? gameTree : gameTree.game,
  );
  const db = await database();
  try {
    const tx = db.transaction("projects", "readwrite");
    await tx.store.put(document, "current");
    await tx.done;
  } finally {
    db.close();
  }
}
export async function loadProjectFromIDB(): Promise<DataModel | null> {
  const db = await database();
  try {
    const document = await db.get("projects", "current");
    return document ? deserializeProject(document) : null;
  } finally {
    db.close();
  }
}
export { serializeProject, deserializeProject } from "./serialization";
