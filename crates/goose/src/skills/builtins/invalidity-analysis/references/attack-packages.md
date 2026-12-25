# Attacking a Patent: Routes, Limits and Packages

> Reference for `invalidity-analysis`, Step 6. Last verified: `2026-12-25` (`freshness_window: 90d`, because the US rules are about to change).
> **Not a docketing system of record.** The attorney confirms every date against the official register and the firm's docketing system.

---

## 1. Routes

| Route | Open | What decides |
| :--- | :--- | :--- |
| **EPO opposition** (Art. 99 EPC) | 9 months from the mention of the grant. The fee must be paid and the grounds, facts and evidence given in that time. | One case for all states. Each side normally pays its own costs. |
| **DPMA opposition** (§59 PatG) | 9 months from the publication of the grant. Only for a patent granted by the DPMA. | As above, for Germany. |
| **Joining an opposition** (Art. 105 EPC, §59(2) PatG) | For a party that the owner sues, within 3 months of the start of the case. | Possible after the opposition period, as long as an opposition is pending. |
| **Unified Patent Court, revocation** | No end date. Only for a European patent that is not opted out. | Fixed fee of EUR 26,500 since 1 January 2026, and the losing side normally pays costs. Bring the full case with the first brief. |
| **German nullity action** (§81 PatG) | **Not while an opposition can still be filed or is pending** (§81(2)). | The losing side normally pays costs `[review]`. |
| **USPTO post-grant review** | Within 9 months of the grant (35 U.S.C. §321). | All main grounds. Broad estoppel (§325(e)). |
| **USPTO inter partes review** | After that time or after a post-grant review ends. Not later than 1 year after the petitioner was served with a complaint (§315(b)). | Only §§102 and 103, on patents and printed publications. Estoppel (§315(e)). |
| **Observations by a third party** (Art. 115 EPC) | While a case is pending at the EPO. | Cheap, and possible without a name. The sender is not a party and cannot appeal. |

**US review, state of December 2026** `[review]`: institution is at the discretion of the office, and its practice changed several times since October 2025. A proposed rule would make petitioners give up other §102 and §103 attacks. It was still under review at the White House on 17 December 2026. Check the current practice before you recommend this route.

## 2. Limits That the Tool Checks

- **Novelty**: exactly one document.
- **Later published applications**: at the EPO, the DPMA, the Unified Patent Court and in German nullity, an application that was filed earlier and published later counts for novelty only. Check that it is a document of the right kind for that state (Art. 54(3) EPC, §3(2) PatG, Art. 139(2) EPC).
- **Grounds**: clarity is not a ground against granted claims in Europe. Added matter is not a ground of its own in the US: there use written description, where the route allows it. An inter partes review takes §§102 and 103 only.

The tool does not check whether an argument is right, whether a date is right, or whether a document is of the right kind.

## 3. What the First Brief Must Hold

- **EPO**: name every ground and the claims that it attacks, with facts and evidence, within the 9 months. Documents and attacks that come later are admitted only at the discretion of the division, and mainly when they are highly relevant. A new ground in the appeal needs the consent of the owner (G 10/91).
- **A public prior use** needs what, when, where, how and by whom, with evidence. Name the missing pieces.
- **The opponent** can act for somebody else, if this is no abuse (G 3/97). Whether the client wants that is a question for the attorney `[review]`.

## 4. Which Packages Fit

Offer 2 to 4 that lead to **different results**. Drop each one that the file does not support.

| Finding | Packages to consider |
| :--- | :--- |
| **One document shows all of claim 1** | (A) Short attack on novelty · (B) The same, with an attack on inventive step that reaches the fallbacks |
| **No single document** | (A) Inventive step from the document with the same purpose · (B) From another lead document, if both are realistic |
| **Added matter in the granted claim** | (A) Lead with it: a limiting feature without basis can leave the owner no way out · (B) Use it as the second attack |
| **Opposition period still open** | (A) Opposition · (B) Watch, with the higher cost of the later routes in the risks |
| **The owner has sued or warned the client** | (A) Opposition, or joining one · (B) Revocation or nullity as a defence in the court case |
| **The fallbacks are not covered** | (A) Attack what is covered now · (B) Search further first, if the time limit allows it |

Few strong attacks are better than many. Put a weak attack in only when it adds something that the others do not have, and say so in the risks.

**An attack also has a price**: the owner learns of the client's interest, can limit the patent to a form that is harder to attack, and can answer with an infringement case. Say this in every package that files something.

## 5. Choices Inside a Package

- **Lead document** for inventive step: 2 to 5 options, each with the verbatim passage and the feature that is missing.
- **Second document** for the missing feature, with the reason why the skilled person would use it.
- **Which claims** are attacked.
- **Which grounds** beyond the prior art are raised.

## 6. Honest Strength

- `strong`: you read the passage, it shows the feature, and the date is clear.
- `fair`: a sound combination, but the other side can reasonably disagree.
- `weak`: the target is not reached, or the attack rests on a document that you did not read in full or whose date is not clear.

Never give a percentage.

## 7. Extras That Go With Any Package

- One more search round for an open target, by its ID.
- A letter to the client in plain language: chances, cost, and what the owner can do in return.
- The interactive claim chart.
- A check whether the product is covered by what the owner can probably keep (`fto-triage`).

## 8. Recommendation

Recommend one package. Give the reason in terms of what the attorney said matters most to the client. If they did not say, prefer the attack that also reaches the fallbacks that cover the client's product. Then say what fact would change the recommendation.
