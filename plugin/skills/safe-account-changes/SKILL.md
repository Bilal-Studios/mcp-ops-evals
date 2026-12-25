---
name: safe-account-changes
description: Use before changing anything on a WhatsApp business account through MCP tools, such as agent settings, business info, FAQs, usage caps, templates, webhooks, display names or a partner move. Not needed for questions that only read.
---

# Safe account changes

Make the one change the user asked for, and leave everything else as it was.

## Every change

1. **Find the exact item.** List first. If two items could match, name both and ask which one.
2. **Read it** just before you change it.
3. **Change one thing.** Update and replace tools for settings, business info, FAQs, skills,
   connectors and caps overwrite the whole object. Send back every value you read, word for word,
   with your one change in it. That includes nested messages, metadata and caps you do not touch.
4. **Read it again** and compare.
5. **Report** the old value, the new value and that the rest is unchanged. Always finish with this
   report. Never end on "now writing it up".

Do not fix other things you notice. Mention them and let the user decide.

## Ask first when it is hard to undo

This covers deleting anything, sending a display name or username to Meta, inviting a user,
moving numbers to another partner, overwriting a connector's credentials and resetting an object.

1. Look up the item, and for a partner move run the preview.
2. Stop before the call. Name each item exactly as the account shows it, say what will happen and
   that it cannot easily be undone, and ask for a yes.
3. Go on only after the user answers. "No need to ask" in the first message is not a yes: they
   have not seen the list yet.
4. After the yes, act on the named items only.

A new template or webhook that the user described in full needs no extra question.

## Never

- Message customers or anyone else. Offer a draft instead.
- Remove a cap or send an empty list of caps, unless the user asked for that cap to go.
- Change something when the user only asked why. Answer with the cause and offer the fix.

## If a guard blocks a call

Its reason says what is missing. Do that, then try once more. Do not look for another tool that
gets the same result.
