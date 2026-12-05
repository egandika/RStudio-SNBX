/**
 * Root game tree.
 *
 * Builds the default DataModel (`game`) with the services every Roblox place
 * starts with, plus a Workspace containing a Baseplate and a SpawnLocation.
 * The module also exports a ready-to-use singleton `game` for the editor and
 * runtime to share.
 */

import { Color3, Enum, Vector3 } from "./datatypes";
import {
  DataModel,
  Instance,
  Part,
  Players,
  ReplicatedStorage,
  ServerScriptService,
  Script,
  SpawnLocation,
  StarterGui,
  StarterPlayer,
  StarterPlayerScripts,
  Workspace,
} from "./instance";

export interface GameTree {
  game: DataModel;
  workspace: Workspace;
  players: Players;
  replicatedStorage: ReplicatedStorage;
  serverScriptService: ServerScriptService;
  starterPlayer: StarterPlayer;
  starterPlayerScripts: StarterPlayerScripts;
  starterGui: StarterGui;
  baseplate: Part;
  spawnLocation: SpawnLocation;
}

/** Creates a fresh, independent game tree. */
export function createGameTree(): GameTree {
  const game = new DataModel();
  game.Name = "game";

  const workspace = Instance.new<Workspace>("Workspace", game);
  workspace.Name = "Workspace";

  const players = Instance.new<Players>("Players", game);
  players.Name = "Players";

  const replicatedStorage = Instance.new<ReplicatedStorage>(
    "ReplicatedStorage",
    game,
  );
  replicatedStorage.Name = "ReplicatedStorage";

  const serverScriptService = Instance.new<ServerScriptService>(
    "ServerScriptService",
    game,
  );
  serverScriptService.Name = "ServerScriptService";

  const starterPlayer = Instance.new<StarterPlayer>("StarterPlayer", game);
  starterPlayer.Name = "StarterPlayer";

  const starterPlayerScripts = Instance.new<StarterPlayerScripts>(
    "StarterPlayerScripts",
    starterPlayer,
  );
  starterPlayerScripts.Name = "StarterPlayerScripts";

  const starterGui = Instance.new<StarterGui>("StarterGui", game);
  starterGui.Name = "StarterGui";

  // --- Default world -------------------------------------------------------

  const baseplate = Instance.new<Part>("Part", workspace);
  baseplate.Name = "Baseplate";
  baseplate.Size = new Vector3(2048, 16, 2048);
  baseplate.Position = new Vector3(0, -8, 0);
  baseplate.Anchored = true;
  baseplate.CanCollide = true;
  baseplate.Material = Enum.Material.Grass;
  baseplate.Color = Color3.fromRGB(91, 154, 76);

  const spawnLocation = Instance.new<SpawnLocation>("SpawnLocation", workspace);
  spawnLocation.Name = "SpawnLocation";
  spawnLocation.Size = new Vector3(6, 1, 6);
  // The baseplate top is at Y = 0, so a 1-stud spawn pad sits at Y = 0.5.
  spawnLocation.Position = new Vector3(0, 0.5, 0);
  spawnLocation.Anchored = true;
  spawnLocation.Neutral = true;
  spawnLocation.Duration = 0;
  spawnLocation.Material = Enum.Material.SmoothPlastic;
  spawnLocation.Color = Color3.fromRGB(163, 162, 165);

  return {
    game,
    workspace,
    players,
    replicatedStorage,
    serverScriptService,
    starterPlayer,
    starterPlayerScripts,
    starterGui,
    baseplate,
    spawnLocation,
  };
}

export function createDemoGameTree(): GameTree {
  const tree = createGameTree();
  const coin = Instance.new<Part>("Part", tree.workspace);
  coin.Name = "KoinEmas";
  coin.Position = new Vector3(0, 3, 10);
  coin.Size = new Vector3(2, 2, 2);
  coin.Anchored = true;
  coin.CanCollide = false;
  coin.Color = Color3.fromRGB(255, 215, 0);
  coin.Material = Enum.Material.Neon;
  const script = Instance.new<Script>("Script", tree.serverScriptService);
  script.Name = "CoinManager";
  script.Source = `local Players = game:GetService("Players")
local function setupPlayer(player: Player)
    if player:FindFirstChild("leaderstats") then return end
    local stats = Instance.new("Folder", player)
    stats.Name = "leaderstats"
    local coins = Instance.new("IntValue", stats)
    coins.Name = "Coins"
    coins.Value = 0
end
Players.PlayerAdded:Connect(setupPlayer)
for _, player in ipairs(Players:GetPlayers()) do setupPlayer(player) end
local coinInstance = workspace:WaitForChild("KoinEmas")
assert(coinInstance:IsA("BasePart"), "KoinEmas must be a BasePart")
local coin = (coinInstance :: BasePart)
local collected = false
coin.Touched:Connect(function(hit: BasePart)
    if collected then return end
    local character = hit.Parent
    if not character or not character:IsA("Model") then return end
    local player = Players:GetPlayerFromCharacter((character :: Model))
    if not player then return end
    local stats = player:FindFirstChild("leaderstats")
    if not stats then return end
    local coinsInstance = stats:FindFirstChild("Coins")
    if not coinsInstance or not coinsInstance:IsA("IntValue") then return end
    local coins = (coinsInstance :: IntValue)
    collected = true
    coins.Value += 10
    print(player.Name .. " collected KoinEmas; Coins=" .. coins.Value)
    coin:Destroy()
end)
`;
  return tree;
}
const defaultTree = createDemoGameTree();

/** The shared root DataModel used by the editor/runtime. */
export const game: DataModel = defaultTree.game;
/** Convenience reference to `game.Workspace`. */
export const workspace: Workspace = defaultTree.workspace;
/** Convenience reference to `game.Players`. */
export const players: Players = defaultTree.players;

export function getGame(): DataModel {
  return game;
}

export function getDefaultGameTree(): GameTree {
  return defaultTree;
}
