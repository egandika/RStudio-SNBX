import {
  deserializeProject,
  serializeProject,
  type ProjectDocument,
} from "../storage/serialization";
import type { DataModel } from "../runtime/instance";
import { assertWireBudget } from "../runtime/runtimeCapabilities";
import { canonicalDocument, documentRevision, EDIT_LIMITS } from "./snapshot";
export interface EditOperation {
  tool: "sbox_upsert_instance" | "sbox_upsert_script" | "delete";
  args: Record<string, unknown>;
}
interface History {
  before: ProjectDocument;
  after: ProjectDocument;
  beforeKey: string;
  afterKey: string;
}
interface Plan extends History {
  id: string;
  revision: string;
  resultRevision: string;
}
export class EditTransactions {
  private plan?: Plan;
  private undoStack: History[] = [];
  private redoStack: History[] = [];
  private busy = false;
  constructor(
    private host: {
      editor: () => DataModel;
      assertEditable: () => void;
      replace: (game: DataModel) => void;
    },
    private apply: (game: DataModel, op: EditOperation) => Promise<void>,
  ) {}
  private snapshot() {
    this.host.assertEditable();
    return serializeProject(this.host.editor(), EDIT_LIMITS);
  }
  async execute(
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    assertWireBudget(args, EDIT_LIMITS.bytes, 64, 50000);
    if (this.busy) throw new Error("Edit transaction busy");
    this.busy = true;
    const check = () => {
      if (signal?.aborted) throw new Error("Edit transaction cancelled");
      this.host.assertEditable();
    };
    try {
      check();
      const before = this.snapshot(),
        beforeKey = canonicalDocument(before),
        revision = await documentRevision(before);
      check();
      if (args.action === "status")
        return {
          target: "emulator-editor",
          revision,
          undoDepth: this.undoStack.length,
          redoDepth: this.redoStack.length,
          planId: this.plan?.id ?? null,
          atomicity: "detached-tree-pointer-swap",
          nativeStudioVerified: false,
        };
      if (args.action === "discard") {
        this.plan = undefined;
        return { status: "discarded", revision };
      }
      if (args.action === "preview") {
        this.plan = undefined;
        if (args.baseRevision !== revision)
          throw new Error("Editor revision conflict");
        if (
          !Array.isArray(args.operations) ||
          !args.operations.length ||
          args.operations.length > 32
        )
          throw new Error("Expected 1..32 edit operations");
        const operations = structuredClone(args.operations) as EditOperation[];
        const detached = deserializeProject(before);
        try {
          for (const operation of operations) {
            check();
            if (
              !operation ||
              ![
                "sbox_upsert_instance",
                "sbox_upsert_script",
                "delete",
              ].includes(operation.tool) ||
              !operation.args ||
              typeof operation.args !== "object" ||
              Array.isArray(operation.args) ||
              Object.keys(operation).some((k) => !["tool", "args"].includes(k))
            )
              throw new Error("Invalid transaction operation");
            await this.apply(detached, operation);
          }
          const after = serializeProject(detached, EDIT_LIMITS),
            afterKey = canonicalDocument(after),
            resultRevision = await documentRevision(after);
          check();
          if (canonicalDocument(this.snapshot()) !== beforeKey)
            throw new Error("Editor changed during preview");
          this.plan = {
            id: crypto.randomUUID(),
            before,
            after,
            beforeKey,
            afterKey,
            revision,
            resultRevision,
          };
          return {
            status: "previewed",
            target: "emulator-editor",
            planId: this.plan.id,
            baseRevision: revision,
            resultRevision,
            operationCount: operations.length,
            document: structuredClone(after),
            changesCommitted: false,
            nativeStudioVerified: false,
          };
        } finally {
          detached.Destroy();
        }
      }
      if (args.acknowledgeMutation !== true)
        throw new Error("Commit/undo/redo requires acknowledgeMutation=true");
      if (args.baseRevision !== revision)
        throw new Error("Editor revision conflict");
      let history: History | undefined,
        document: ProjectDocument,
        expected: string;
      if (args.action === "commit") {
        if (!this.plan || args.planId !== this.plan.id)
          throw new Error("Missing or stale transaction plan");
        history = this.plan;
        document = this.plan.after;
        expected = this.plan.beforeKey;
      } else if (args.action === "undo") {
        history = this.undoStack[this.undoStack.length - 1];
        if (!history) throw new Error("No transaction to undo");
        document = history.before;
        expected = history.afterKey;
      } else if (args.action === "redo") {
        history = this.redoStack[this.redoStack.length - 1];
        if (!history) throw new Error("No transaction to redo");
        document = history.after;
        expected = history.beforeKey;
      } else throw new Error("Unknown transaction action");
      check();
      if (canonicalDocument(this.snapshot()) !== expected)
        throw new Error(
          "Editor changed outside transaction history; refusing to overwrite",
        );
      const replacement = deserializeProject(document);
      let installed = false;
      try {
        check();
        if (canonicalDocument(this.snapshot()) !== expected)
          throw new Error("Editor revision conflict");
        this.host.replace(replacement);
        installed = true;
      } finally {
        if (!installed) replacement.Destroy();
      }
      if (args.action === "commit") {
        this.undoStack.push(history);
        if (this.undoStack.length > 4) this.undoStack.shift();
        this.redoStack = [];
      } else if (args.action === "undo") {
        this.undoStack.pop();
        this.redoStack.push(history);
      } else {
        this.redoStack.pop();
        this.undoStack.push(history);
      }
      this.plan = undefined;
      return {
        status:
          args.action === "commit"
            ? "committed"
            : args.action === "undo"
              ? "undone"
              : "redone",
        target: "emulator-editor",
        revision: await documentRevision(document),
        undoDepth: this.undoStack.length,
        redoDepth: this.redoStack.length,
        nativeStudioVerified: false,
        atomicity: "detached-tree-pointer-swap",
      };
    } finally {
      this.busy = false;
    }
  }
}
