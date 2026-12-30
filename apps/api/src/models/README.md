# TEED weights

`teed.bin` holds the weights of TEED (Tiny and Efficient Edge Detector), a 59,000-parameter model that
finds the lines in a photo. `services/teed.ts` runs it.

- Source: https://github.com/xavysp/TEED at `40fa4b1391dc6424f88989d0ca75d5b592c8681d`,
  file `checkpoints/BIPED/7/7_model.pth`
- Licence: MIT, see `LICENSE-TEED.txt`
- Format: every tensor in the checkpoint's own order, as little-endian 32-bit floats with nothing in between
