# Shared expenses

Keeps track of who paid for what in a group, and who owes whom. Everything is in memory.

    expenses/models.py    Expense, Transfer and Debt
    expenses/errors.py    everything the library raises
    expenses/money.py     reading, showing and splitting amounts
    expenses/group.py     the entry point: members, expenses, balances
    expenses/settle.py    the payments that settle a group
    expenses/debts.py     who owes whom, pair by pair
    expenses/report.py    text for people to read

## Rules

- Money is a whole number of cents everywhere. Only money.py turns it into text or back.
- The shares of a bill always add up to exactly the bill. Each share is first rounded down to a
  whole cent; the cents left over then go out one each, starting with the first person on the bill.
- A refund is an expense with a negative amount. It is split exactly like the bill it takes back,
  with every sign turned round: if the shares of the bill were 3.34, 3.33 and 3.33, those of the
  refund are -3.34, -3.33 and -3.33.
- A bill lists the people who share it. Someone who brought a guest is listed twice and pays two
  shares.
- A balance is what the group owes a person: positive for someone who paid more than their share,
  negative for someone who still has to pay.

## Tests

    python3 -m unittest discover -s tests -t .
