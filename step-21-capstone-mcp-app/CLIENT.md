# Client: a grocery store in Sanghar

> Filled in by Asad from a real 30-minute interview with a small business owner, or a classmate playing one. Nothing here may be made up. Leave out anything the client wants private: this repo is public.

## 1. Discovery (30 minutes)

Date: 2026-12-24 · Who: the owner · Business: a new grocery store in Sanghar

| Ask | Their answer, in their words |
| --- | --- |
| How do you know today how much of something you have? |Register or sometimes manually |
| Tell me about the last time you ran out. What did it cost you? |Thora ziada nahi tha takreeban 12000 ke kareeb |
| How do you decide what to order, and from whom? |Backery items, Asharfi Bakers Nawabshah |
| Who may order? Who has to say yes? |Humara owner order deta hai aur wohi approval bhi deta hai |
| How do you count your stock, and how often? What happens to that list? |Register se ya kabi andaaze se hafte mein 2 se 3 bar |
| What happens when a delivery is late or incomplete? |dusri bakers se maal mangwana parta hai majboori mein |
| Who should never see your prices? |clients na dekhen aur kaam karne wale |
| Do you or your staff use Claude or ChatGPT already? On what device? |kabhi nahi |
| If this worked perfectly in three months, what would be different? |jaise bare maals mein list ajati hai automatic se stock ke khatam hone ki price ki |
| What do you pay for today to manage this? |iska hisaab nahi hai |

What surprised me: abhi tak stock book mein maintain kar rahe hain. (They still keep the stock in a paper book.)

## 2. Proposal (one page)

**The problem, in their words:** owner manually stock count karta hai aur usko pata nahi chalta ke kaunsa product reorder karna chahiye.

**What you get:** a stock and purchasing assistant inside Claude or ChatGPT. Ask what is in stock, what is low and what is late; make orders that a manager approves; receive deliveries; import a count or a price list from a spreadsheet.

**Not included:** sending orders to suppliers by email (the app prepares the order, you send it), accounting, barcode scanners, a phone app of its own, more than one warehouse, email alerts.

**What we need from you:** a product list and one price list per supplier, one manager who decides, and a Claude or ChatGPT plan that allows custom connectors.

**Timeline:** · **Price:** (section 3) · **Agreed on:**

## 3. Price

| | Per month |
| --- | --- |
| Costs (NOTES.md, Price) | |
| Support time I expect | |
| **Price to the client** | $200 (naya store hai is liye) |
| One-time setup | |

What they said about the price:

## 4. Demo notes

Date: 2026-12-24 · Who was there: the owner and Asad · Which app: (Claude). Asad ran the app; the owner watched, because they do not use a laptop.

| What they tried | What happened | What they said |
| --- | --- | --- |
| check cooking oil stock | stock successfully displayed| owner satisfied |
| check low-stock items	| low-stock products displayed	| wants reorder suggestions |
| record a delivery | delivery recorded	| wants partial delivery support |

What I will change because of it: nothing for now (Asad's decision). Partial deliveries and the reorder form are already in the app. One wish is open: the owner does not want workers to see prices, and staff can see supplier prices today, so only the owner should be invited until that changes.

## 5. Acceptance tests, in their words

| # | "It works if..." | Result (passed / failed) | Date | Note |
| --- | --- | --- | --- | --- |
| 1 |I can see how much stock is available. | passed | 2026-12-24 | run by Asad on staging, not by the owner |
| 2 |I receive accurate low-stock information. | passed | 2026-12-24 | run by Asad on staging, not by the owner; the numbers are checked in `verification/oracle.md` |
| 3 |I can approve or reject purchase orders. | passed | 2026-12-24 | run by Asad on staging, not by the owner: PO-0006 approved, PO-0005 rejected |
| 4 |I can record partial deliveries. | passed | 2026-12-24 | run by Asad on staging, not by the owner: 90 of 100 bags of sugar on PO-0004 |
| 5 |I can import stock counts from Excel or CSV. | CSV passed, Excel not supported | 2026-12-24 | run by Asad on staging, not by the owner; an Excel file must be saved as CSV first |

Use the ones with a number in the answer as cases in `verification/oracle.md`.
