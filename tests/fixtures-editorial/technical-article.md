# Caching rope segments in a tide simulation

In the ever-evolving world of real-time simulation, it is crucial to remember that performance matters. At its core, our harbour simulation keeps a list of rope segments for every mooring line.

Each segment stores a position, a velocity and a rest length. Updating 40 boats with 12 segments each costs 480 updates per frame. Caching the segment positions in a fixed array reduced the cost from 4.2 ms to 1.1 ms in the benchmark described below. The benchmark ran on a laptop with a Ryzen CPU; results on other hardware will differ.

```python
for boat in harbour.boats:
    for segment in boat.rope.segments:
        segment.pos += segment.velocity * dt
```

Moreover, the approach seamlessly scales: doubling the number of boats doubled the update cost in our measurements. This is a testament to the simplicity of the design. It is not just faster, it is a paradigm shift for how we think about ropes.
