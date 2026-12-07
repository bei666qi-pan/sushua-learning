# 2048 source

The movement, traversal, single-merge rule, scoring and random tile logic in
`src/features/uploads/game-2048-model.ts` are adapted from Gabriele Cirulli's
[2048](https://github.com/gabrielecirulli/2048), commit
`478b6ec346e3787f589e4af751378d06ded4cbbc` (`js/game_manager.js`, `js/grid.js`
and `js/tile.js`). Copyright (c) 2014 Gabriele Cirulli, MIT; see `LICENSE.txt`.

SuShua uses immutable TypeScript state and tile identities for React animation,
scoped keyboard/pointer input, versioned local saves, and the existing waiting
area's lifecycle and visual components. The original global input handlers,
DOM actuator, styles and application bootstrap are not included. No remote
scripts or services are required. Finished boards remain available until restart.
