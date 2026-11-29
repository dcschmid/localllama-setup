# Devlog 14: Rain, ropes and a rewritten harbour

In today's fast-paced game development landscape, it is important to note that every update is a journey. This week we are thrilled to announce that our cutting-edge harbour system is finally here, and it is a game-changer for Saltmarsh.

Not just a new coat of paint, but a complete rethinking of how boats move. We delved into the old code and discovered that mooring lines were simply teleporting. Now each rope has weight, and a boat swings with the tide. Furthermore, the new system seamlessly integrates with the weather, unlocking unprecedented possibilities for storms.

Performance was a challenge. The first version cost 4.2 ms per frame on my laptop with 40 boats in the harbour. After caching the rope segments it dropped to 1.1 ms. We also fixed 12 bugs, including the one where Captain Hale walked through his own boat.

Next week we will tackle the lighthouse. In conclusion, the future of Saltmarsh is brighter than ever, and we can't wait to embark on this journey together with you!
