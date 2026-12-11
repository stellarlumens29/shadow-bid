# Shadow Bid — 3-minute video pitch (real person, he records it)

Zama bans AI-generated video and voice for this pitch — record it yourself,
to camera, in one take if you can. Under 3 minutes. Structure:

## 0:00–0:20 — Hook (to camera)
"Every auction has the same problem. The second you place a bid, everyone
sees it. And the second everyone sees it, the game is already rigged."
Then: "I built an auction where nobody sees your bid until the hammer falls."

## 0:20–0:50 — The game (screen share of the demo)
Show the live demo: a round with a prize pot, the countdown, the bid box.
"Pick a number from 1 to 1000. It gets encrypted in your browser before it
leaves your machine. The contract stores ciphertexts only — it never sees a
single bid."
Place a bid live on camera.

## 0:50–1:30 — The twist (to camera + demo)
"Here is what makes it a real game. Highest unique bid wins. Bid the max
and someone else does too, and you both lose. You have to guess a number
nobody else picked."
Show two bids tying at the top and cancelling, then the next unique bid
winning. "It is a sealed game of chicken."

## 1:30–2:10 — The confidentiality (demo: resolve + finalize)
"After the deadline, anyone resolves the round. The contract finds the
winner homomorphically — the whole comparison runs on encrypted data."
Click Resolve, then Finalize. "Only the winning bid is ever decrypted, with
a KMS proof the contract verifies on-chain. Every losing bid stays sealed
forever. The relayer will not decrypt them, because the contract never
marks them decryptable."
Point at the losers list on screen: "sealed forever".

## 2:10–2:40 — Fairness in one breath (to camera)
"Bids are points, not escrowed ETH — so no bid can ever leak through a
wallet balance. One bid per address. A solo player can play against a
sealed house reserve. And anyone can resolve, so the game can never be
stalled."

## 2:40–3:00 — Close (to camera)
"I built Shadow Bid on the Zama Protocol because confidentiality is not a
feature here, it is the whole game. Try it on Sepolia — link is below."
End card: demo URL + contract address.

## Recording notes
- Film in daylight, phone is fine, landscape.
- Screen-share segments: record the demo separately and cut them in, or share
  your screen live — either is fine, it is still you presenting.
- Keep the demo round short (create a 2-minute round before you start
  recording so the deadline lands inside the take).
- Do not read the script word for word — talk it through in your own words.
  The beats above are the checklist, not a teleprompter.
