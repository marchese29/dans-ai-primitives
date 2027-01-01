Frontend code is still code.  Everything in the backend rubric applies here - read "business logic" as "state logic" and carry on.  Same goes for the test rubric.  This one only covers what those two don't: the smells that show up because there's a screen involved.

What this rubric has nothing to say about is taste.  What the app looks like, how it moves, whether a swipe needs a button next to it - those are product decisions and they live in the repo's style file.  This rubric cares about how the thing is built.  A reviewer that wants to complain about the look has to point at the style file.  If they can't, it isn't a finding.

A few of the backend smells dress differently on the frontend, so it's worth knowing what they look like here:
* **Drowning in `NULL`** is `?.` on every single access, or a pile of `isLoading` / `isError` / `data` flags that can be combined in ways that make no sense.
* **Walking when we should be parsing** is a component reading the raw event payload.  Parse it once where the stream comes in.
* **Leaking Abstractions** is a CSS selector that reaches into the markup of a library component.
* **Re-inventing the wheel** is a hand-built dialog, menu or button when the component library already has one.

A good frontend PR has a few key characteristics on top of the backend ones:
* State logic lives apart from the components.  A component renders a decision that was made somewhere else - it doesn't make one.
* Every value has one owner.  If it came from the server then the server's copy is the truth and nobody else keeps their own.
* The states a screen can be in are spelled out - loading, failed, stale, empty - and the impossible combinations can't even be written down.
* The browser and the component library do the heavy lifting.  We build on what they give us.
* Colors, spacing and sizes come from the theme.
* State logic is *systematically* tested without rendering anything, and component tests check what a person would actually see.

These are the smells I'd expect to see when one of those is missing:

## Code smells

**Logic in the view**
A component should be boring.  It gets handed what to show and it shows it.  When a component starts deciding things - is this task overdue, who's allowed to postpone it, what comes next - we've put a rule somewhere that can only be reached by drawing the screen.

*What it signals*:
State and view never got pulled apart, or the state layer is missing something and the component made up the difference.

*Risks*:
* The rule can only be tested by rendering, so the test author is going to come back with friction (and they'd be right)
* The next component that needs the same rule writes it again, and then the two drift

*Example Questions*:
* Can this rule be tested without rendering anything?  If not, why does it live here?
* This component works out the due label from the raw task - should it just be handed the label?

---

**Two sources of truth**
The server already told us what the value is.  Then a component copies it into its own state, and now there are two of them, plus an effect whose whole job is keeping them in agreement.  An effect that watches one piece of state so it can set another is the tell.

*What it signals*:
Nobody decided who owns the value.  It also usually means the flow isn't linear anymore - it's a chain of things reacting to other things.

*Risks*:
* The copies will disagree eventually.  The screen shows something stale and nobody can say which one was right
* Chains of effects are close to impossible to follow in review

*Example Questions*:
* Who owns this value?
* Can this be worked out from what we already have instead of being stored?
* This effect only exists to sync A into B - what breaks if we delete B?

*Special Note*:
State that really is local is fine - text someone is halfway through typing, whether a sheet is open.  The smell is a second copy of something that already has an owner.

---

**Fighting the platform**
The browser has a button.  It handles focus, the keyboard and screen readers for free.  A `div` with a click handler handles none of that until we write each piece by hand.  Same story with the component library: if it ships a dialog, we don't build a dialog.

*What it signals*:
This is wheel re-invention, just against the platform this time.  Sometimes it means the library's component can't do what the design wants - that's a conversation to have out loud, and a workaround buried in a component is the wrong place to have it.

*Risks*:
* The hand-built version misses things the real one does that nobody thought to list
* Overrides that reach into a library's internals break on the next upgrade

*Example Questions*:
* Is there a native element or a library component that already does this?
* What did the library's version not do that made us write our own?

---

**Values outside the theme**
A hex color typed into a component.  13px here, 14px there.  A width that happens to be exactly one phone wide.  What the values are is taste and this rubric has no opinion.  That they all come from one place is structure.

*What it signals*:
Either the theme is missing something the design needs, or nobody looked.

*Risks*:
* Changing the look means hunting down every literal
* Screens drift apart from each other one pixel at a time
* Hard-coded sizes are fine right up until the next screen size shows up
* The repo's style file can't be enforced if nothing is forced to go through it

*Example Questions*:
* Is there a theme value for this?  If there isn't, should there be?
* What happens to this layout on a screen half as wide?  Twice as wide?

---

**Unanswered waiting and failure**
Every call to the server can be slow, can fail, and can come back saying someone else got there first.  The smell is code that only wrote the happy answer.  Its cousin is the catch-everything that swallows the failure and shows nothing.

*What it signals*:
Error handling wasn't intentional.  It can also mean the story never said what should happen - in which case the right move is to escalate, and inventing an answer isn't.

*Risks*:
* A spinner that never stops
* Someone's change is lost and they're never told
* The same failure gets handled three different ways in three components

*Example Questions*:
* What does the person see while this is in flight?  What about when it fails?
* Where is the one place that decides what a stale write does?
* This catch logs and moves on - does the person know their change didn't save?

*Special Note*:
What the answer looks like is taste.  Having one is the rule.

## Test smells

The nine in the test rubric all still apply.  "Waiting on the clock" already covers sleeping until the UI settles, and "Asserting behavior that isn't yours" already covers testing the component library.  These two are new:

**Snapshots**
A snapshot test says "the output is whatever it was last time".  It fails on every change and can't tell you which changes matter.  By the third time someone regenerates them without reading the diff, they assert nothing at all.

*What it signals*:
The author didn't know what the component is supposed to do, so they recorded what it does.

*Risks*:
* Approving snapshot updates turns into a reflex
* The coverage number looks great with no real assertion behind it

*Example Questions*:
* What behavior is this protecting?  Can we assert that directly?
* If this snapshot changed tomorrow, how would a reviewer know if that's a bug?

---

**Asserting on markup**
Finding an element by its class name, its position in the tree or a test-only id, then checking its attributes.  This is the frontend version of reading private fields.  The test-only id is also code that only the tests use.

*What it signals*:
Either the test is checking how the component is built, or the thing under test has no name a person could find it by - and that second one is a problem with the component.

*Risks*:
* Tests break on a harmless refactor
* Tests pass while the screen is broken for an actual person

*Example Questions*:
* Could a person using the screen find this the same way the test does?
* If we swapped the component library tomorrow, which of these tests *should* fail?
