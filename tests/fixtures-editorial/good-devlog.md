# Devlog 15: The lighthouse keeper learns to say no

I spent most of this week on one character. Ines, the lighthouse keeper, used to answer every question with the same three lines. Now she remembers whether you helped with the lamp, and she answers differently if you did not. It is a small change in the dialogue files and a surprisingly large one in the room: players stopped skipping her.

The cost was bookkeeping. Each of her 31 lines now carries a flag, and the flags live in one table so I can read them side by side. I broke the table twice before it stayed readable.

Next week: the storm sequence. I have not decided yet whether the lamp should fail on purpose.
