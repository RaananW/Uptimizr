# @uptimizr/demo

## 0.0.21

### Patch Changes

- Updated dependencies [d50b71a]
  - @uptimizr/db@2.6.0

## 0.0.20

### Patch Changes

- Updated dependencies [567cfde]
- Updated dependencies [a8880b3]
  - @uptimizr/metrics@0.5.0
  - @uptimizr/db@2.5.0

## 0.0.19

### Patch Changes

- Updated dependencies [ff6ee4e]
- Updated dependencies [052339e]
- Updated dependencies [8f00082]
- Updated dependencies [4ff24de]
- Updated dependencies [cd7d961]
  - @uptimizr/metrics@0.4.0
  - @uptimizr/db@2.4.0
  - @uptimizr/schema@1.4.0

## 0.0.18

### Patch Changes

- d6680ce: The demo serves `GET /api/v1/context` from its in-browser store, so its assistant starts with the real scene, mesh and event names.
- Updated dependencies [178803c]
- Updated dependencies [2ff6f8b]
- Updated dependencies [5439322]
- Updated dependencies [ed63468]
- Updated dependencies [317a0b5]
- Updated dependencies [3a608fc]
- Updated dependencies [8385e02]
- Updated dependencies [f2ac80d]
- Updated dependencies [436e285]
- Updated dependencies [9ec075e]
  - @uptimizr/metrics@0.3.0
  - @uptimizr/db@2.3.0

## 0.0.17

### Patch Changes

- Updated dependencies [0158e9a]
  - @uptimizr/db@2.2.4
  - @uptimizr/schema@1.3.2

## 0.0.16

### Patch Changes

- Updated dependencies [a00f8ce]
  - @uptimizr/schema@1.3.1
  - @uptimizr/db@2.2.3

## 0.0.15

### Patch Changes

- Updated dependencies [1a3976f]
  - @uptimizr/schema@1.3.0
  - @uptimizr/db@2.2.2

## 0.0.14

### Patch Changes

- Updated dependencies [c51ab93]
  - @uptimizr/db@2.2.1

## 0.0.13

### Patch Changes

- 6aae8f1: Stop the demo storing a batch twice when its page is busy. The service worker hands each collector
  request to the demo page and answered `504` if the page had not replied within 15 s, though the
  page still applied the batch when it got to it. The SDK retried the `504`, and the batch was
  stored twice, clicks included. A collect request that times out is now answered `202 Accepted`,
  since the page already holds the batch; reads still get `504`.

## 0.0.12

### Patch Changes

- Updated dependencies [0e8b8a8]
- Updated dependencies [6d883d0]
- Updated dependencies [fa842eb]
- Updated dependencies [8041ca2]
  - @uptimizr/schema@0.6.0
  - @uptimizr/db@0.8.0

## 0.0.11

### Patch Changes

- Updated dependencies [1bb9846]
  - @uptimizr/db@0.7.3

## 0.0.10

### Patch Changes

- Updated dependencies [59fd29b]
  - @uptimizr/db@0.7.2
  - @uptimizr/schema@0.5.1

## 0.0.9

### Patch Changes

- Updated dependencies [a7aad24]
  - @uptimizr/db@0.7.1

## 0.0.8

### Patch Changes

- Updated dependencies [4751b5d]
- Updated dependencies [e39cbc7]
- Updated dependencies [3c0a20b]
- Updated dependencies [db331a3]
- Updated dependencies [de0836d]
- Updated dependencies [3193a21]
- Updated dependencies [541c97a]
- Updated dependencies [31ae82b]
- Updated dependencies [53a4695]
- Updated dependencies [b0ac76e]
- Updated dependencies [ab4e3c5]
- Updated dependencies [872d4b2]
  - @uptimizr/db@0.7.0
  - @uptimizr/schema@0.5.0

## 0.0.7

### Patch Changes

- Updated dependencies [08c4abd]
- Updated dependencies [a580f5e]
- Updated dependencies [c8887f7]
  - @uptimizr/schema@0.4.0
  - @uptimizr/db@0.6.0

## 0.0.6

### Patch Changes

- Updated dependencies [fa6c472]
- Updated dependencies [32248e0]
  - @uptimizr/schema@0.3.0
  - @uptimizr/db@0.5.0

## 0.0.5

### Patch Changes

- Updated dependencies [b5c7eac]
  - @uptimizr/db@0.4.0

## 0.0.4

### Patch Changes

- Updated dependencies [9e22ebd]
- Updated dependencies [394d5c8]
- Updated dependencies [e5ce02c]
  - @uptimizr/schema@0.2.0
  - @uptimizr/db@0.3.0

## 0.0.3

### Patch Changes

- Updated dependencies [df5b66b]
  - @uptimizr/schema@0.1.1
  - @uptimizr/db@0.2.1

## 0.0.2

### Patch Changes

- Updated dependencies [e78029b]
  - @uptimizr/db@0.2.0

## 0.0.1

### Patch Changes

- Updated dependencies [b2b7b44]
  - @uptimizr/schema@0.1.0
  - @uptimizr/db@0.1.0
