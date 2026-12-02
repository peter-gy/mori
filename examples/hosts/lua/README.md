# Lua playground

The Lua host serves a bouncing ball and a level editor. Start the host in one terminal and open the web client in another. Run these commands at the mori repository root after [setup](../../../README.md#getting-started).

```sh
bun examples/hosts/lua.ts
```

```sh
bun run --cwd apps/@mori-web build
bun apps/@mori-cli/src/main.ts web --port 0 --print-launch-link
```

Open the printed link. Under **Notebooks**, choose **physics.lua** on **mori-lua**. Click **Run notebook** to start the Lua runtime and display the **scene** cell. **Inputs** opens beside **Notebook** once the runtime declares its live inputs.

Drag `gravity` under **Inputs → Live bindings** and release. The ball continues its flight at its current position and velocity under the new acceleration. The curve beside it shows the ball's height through the next bounce, with its duration on the time axis. Changing `radius` resizes the ball. With reduced motion enabled, the output shows the sampled position and the full trajectory.

Choose **level.lua** and click **Run notebook**. Adjust `width` to move the platform edges along the ruler. Both scenes use a single Lua state per running notebook. Other clients attached to that notebook see the accepted values and the updated drawing. Restarting a runtime restores that scene's defaults.

The host declares the scene's top-level `local` literals that are not controls as source parameters, so **physics.lua** offers `floor` under **Inputs → Source parameters**. Set it to 200, and the client edits `local floor = 160` in the source and runs the scene. A run of edited source loads the scene into a fresh Lua state and applies the current value of each live input, so a gravity you set stays while the shaft changes. The playground keeps an edited scene in memory while the host runs, so the header reports it as not saved. [Use Inputs](../../../apps/@mori-web/README.md#use-inputs)

[Wasmoon](https://github.com/ceifa/wasmoon) runs Lua 5.4 compiled to WebAssembly in the host. The [physics scene](physics.lua) computes a trajectory when a client runs the scene or accepts an input. The browser plays that trajectory between changes. The [level scene](level.lua) implements the same control and drawing functions for the platform.

## Link the scenes

Start both Lua runtimes and run **scene** in each notebook. In another terminal, serve the composite notebook with read access to both sources.

```sh
bun apps/@mori-cli/src/main.ts serve compose examples/hosts/lua --port 0 \
  --grant mori-lua:physics.lua --grant mori-lua:level.lua
```

Open **landing.mori** on the composite host and run its cells. Its link cells read the ball radius and platform width at their published revisions. The JavaScript cell computes the clearance between the ball and the edges of the platform. With the starting width of 160 and a radius of 12, clearance is 136. Set the radius to 20 and the composite updates clearance to 120. The composite's Lineage view shows which revisions the result used. [Composite links](../../../packages/@mori-compose/README.md#linked-notebooks)
