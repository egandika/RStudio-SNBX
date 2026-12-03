import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const dir = await mkdtemp(join(tmpdir(), 'rstudio-test-'));
try {
  for (const name of ['datatypes', 'instance', 'gameTree']) {
    const source = await readFile(`src/runtime/${name}.ts`, 'utf8');
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    });
    await writeFile(join(dir, `${name}.mjs`), outputText.replace(/from "\.\/(\w+)"/g, 'from "./$1.mjs"'));
  }
  const { Signal, Vector3, CFrame, Color3, UDim2 } = await import(pathToFileURL(join(dir, 'datatypes.mjs')));
  const { Instance } = await import(pathToFileURL(join(dir, 'instance.mjs')));
  const { createGameTree } = await import(pathToFileURL(join(dir, 'gameTree.mjs')));
  const signal = new Signal();
  let count = 0;
  signal.Once(() => count++);
  const waited = signal.Wait();
  signal.Fire(42);
  signal.Fire(43);
  assert.equal(count, 1);
  assert.deepEqual(await waited, [42]);
  assert.equal(Vector3.new(3, 4, 0).Magnitude, 5);
  assert.deepEqual(Vector3.xAxis.Cross(Vector3.yAxis), Vector3.zAxis);
  assert.ok(CFrame.new(Vector3.zero, new Vector3(0, 0, -1)).LookVector.FuzzyEquals(new Vector3(0, 0, -1)));
  assert.equal(Color3.fromHex('#ffffff').R, 1);
  assert.equal(UDim2.new(1, 2, 3, 4).Y.Offset, 4);
  const model = Instance.new('Model');
  const folder = Instance.new('Folder');
  const part = Instance.new('Part', model);
  part.Name = 'TestPart';
  let removed = 0, added = 0, changed = 0;
  model.ChildRemoved.Connect(() => removed++);
  folder.ChildAdded.Connect(() => added++);
  part.GetPropertyChangedSignal('Name').Connect(() => changed++);
  part.Name = 'Renamed';
  part.Parent = folder;
  assert.equal(removed, 1);
  assert.equal(added, 1);
  assert.equal(changed, 1);
  assert.equal(model.GetChildren().length, 0);
  assert.throws(() => { folder.Parent = part; });
  assert.ok(part.IsA('BasePart'));
  assert.ok(Instance.new('SpawnLocation').IsA('BasePart'));
  assert.equal(folder.FindFirstChild('Renamed'), part);
  const waiting = folder.WaitForChild('Later', 1);
  const later = Instance.new('Folder'); later.Name = 'Later'; later.Parent = folder;
  assert.equal(await waiting, later);
  assert.equal(await folder.WaitForChild('Missing', 0.001), undefined);
  const clone = folder.Clone();
  assert.notEqual(clone.Id, folder.Id);
  assert.notEqual(clone.GetChildren()[0], part);
  assert.equal(clone.GetChildren()[0].Name, part.Name);
  folder.Archivable = false;
  assert.equal(folder.Clone(), null);
  const touch = part.Touched.Connect(() => {});
  folder.Destroy();
  assert.equal(part.Parent, null);
  assert.equal(touch.Connected, false);
  assert.equal(folder.GetDescendants().length, 0);
  const tree = createGameTree();
  assert.equal(tree.game.Workspace, tree.workspace);
  assert.equal(tree.baseplate.GetFullName(), 'Workspace.Baseplate');
  assert.equal(tree.starterPlayerScripts.Parent, tree.starterPlayer);
  assert.equal(tree.workspace.GetChildren().length, 2);
  assert.notEqual(createGameTree().game, tree.game);
  console.log('Runtime tests passed: datatypes, signals, hierarchy, events, clone, destroy, timeout, default tree.');
} finally {
  await rm(dir, { recursive: true, force: true });
}
