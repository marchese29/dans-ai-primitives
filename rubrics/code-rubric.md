AI code reviewers have proven to be monumentally useful at finding hard-to-identify bugs and weird edge cases.  But something is often lost on them since their task is often very under-scoped.  Yes we want them to find bugs, but there are so many other things that a human review provides still.

As a human reviewer I can not get into the details like a computer does, so I rely heavily on my sense of "smell".  A backend PR has several things that smell good and bad about it.  Often, smells point us to underlying misses in our assumptions, or better opportunities for a clean approach.  They also come out when we are forced to deal with bad design and architecture decisions at the implementation level.

A good back-end PR has a few key characteristics that I find nearly non-negotiable (nothing is absolute, these may be okay if we go into them knowing the risks and clear minded).
* All business logic (if any) is well-contained, reads linearly rather than needing to traverse levels of abstraction, and is properly separated in its concerns.  Each unit of the PR is doing what it *should* do.
* Key decisions about behavior should be easy to spot - not buried as a random null check 7 layers deep in the call stack with some private function that is innocuously named
* Error handling is intentional - they are handled in the right place, only once, and responded to appropriately (be it a log, crash, failure, etc.)
* The separation of concerns is clear - problems are solved at the right layer of abstraction that keeps with repo precedent and reflects good taste that doesn't create yet more problems to solve
* Business logic is *systematically* tested by unit tests that are well-organized and only validate within the tested layer

I have noticed some really common smells with AI-generated code: each is indicative of a potentially bigger issue at hand (though it might just be code that needs fixing)

**Drowning in `NULL`**
It seems like every single function is defending against `NULL` (or `null`, `nil`, `None`, `undefined`: whatever the language calls it).  It's not that null safety is a bad thing inherently; it's that we shouldn't mindlessly be checking for it without contemplating if it's: a. Legitimate for the value to actually be null there and b. Sensible to find ourselves in that situation

*What it signals*:
Null checks belong in validation code, and validation code is usually its own concern that should be self contained.  A dizzying set of null checks on the call stack is a good indication that validation isn't happening in the right place.

*Risks*:
* Without validation living in one place, we are leaving it on the reviewer(s) to keep the state machine in their head.  Things are going to get missed

*Example Questions*:
* Should we be validating in one place rather than spreading these null checks around?
* Does this data we're checking actually belong together with other data being passed around and checked?  Perhaps parsing into a data object is the right way to centralize validation?
* What actual scenario would cause <value being checked> to be null?  Is that reasonable?  If no, can the null be prevented earlier in the flow? (It can be acceptable in some scenarios to do null checks just to make a compiler or type checker happy; but this is uncommon)

---

**Re-inventing the wheel**
By now it's well-known that LLM's write lots of duplicate code - and of course as reviewers we should point it out when we spot it.  But code-reuse goes beyond just being DRY enough and the risks of implementing things multiple times.  Code duplication and re-inventing the wheel can also be a sign of a structural problem.  Sometimes as a programmer we have to stop in the middle of implementing because it just *feels* like we can't be the first person in this repo/company that has solved this problem.  Also, being too DRY is a smell that we're doing code re-use for its own sake and our application is too generalized for what it needs to do.

*What it signals*:
Repeated code and wheel-reinvention can sometimes imply that we are not considering how two different things may be related (or we're trying to shoehorn a relation where there shouldn't be one).

*Risks*:
* The more times we implement something, the more places have to be involved when we want to change it (and the more opportunities to miss something)
* If there's already a blessed way of doing something - it probably has been more rigorously tested than a scratch implementation which hasn't lived a life to see what bugs and edge cases there are.

*Example Questions*:
* These 5 functions all follow the same (though slightly different) structure - is there a common thread between them that we could encode as "core" logic to their commonality?
* This abstraction is certainly clean, do we have any reason to believe we will ever actually need this level of extensibility?  Are we paying for that extensibility with complexity?

---

**Leaking Abstractions**
Code that separates concerns well will make sure that each module is responsible for one core thing, and it does not build that on assumptions about how other things work under the hood.  Sometimes this is as obvious as a private field or internal state access between files; other times its code that is more public than it needs to be solely for the sake of testing.

*What it signals*:
Often this is a sign that some problem or issue is being solved in the wrong layer of abstraction - other times this could be signalling that we have modeled our (metaphorical) state machine incorrectly.

*Risks*:
This often doesn't cause problems in the short term - but just like physical infrastructure, if you build a foundation that leaks, then build a house on top of it you will have a harder time building the house, and a harder time fixing the leak afterwards.

*Example Questions*:
* Is this module the right place to be dealing with the concern of permissions, or is there a better place we should put all of our data-hiding code?
* Is this function public only for the sake of testing?  If so, is the concern separate enough to be in its own module/file?
* I'm worried by this private access that this class relies on the inner workings of `OtherClass` and will break or behave in unexpected ways if we decide to change `OtherClass` some day.

---

**Novels for Comments**
Comments are nice - novels are not and defeat the explanatory purpose of comments.  I'm especially weary of comments that are longer than the function body they adorn

*What it signals*
This usually means that some key finding during implementation is encoded in english and buried in the call stack.  Significant decisions/findings should be easy to spot and self-explanatory most of the time.

*Risks*:
Too many of these and you end up with boy who cried wolf - reviewers just stop reading comments.  The follow up is then future people who either miss them entirely, or decode intent incorrectly from them by mis-assigning the weight of decisions.

*Example Questions*:
* This comment makes it seem like this null check is the linchpin of the PR - does it make sense buried this far in the call stack?
* This comment is using a ton of terminology that doesn't seem directly relevant to this PR's content - did you find something relevant during implementation that we should distill into a key finding?

---

**Walking when we should be parsing**
Sometimes it makes sense to just walk our data directly as we go and other times we should really parse our data first before just accepting on faith that the data will show up in the right format forever.  Often we can avoid code complexity by pre-structuring our data with an up-front walk/parse rather than running logic as we walk.  There is a balance here - sometimes walking is the more elegant approach; judgement is necessary.

*What it signals*
This is an extension of wheel re-invention so it comes with all the same fun stuff.  Separately, it's a signal that we aren't using a language's type system to our full advantage and that leaves us on the hook to do a whole lot of validation ourselves.

*Risks*:
* If your input data format ever changes, you may never know and break in a silent and bad way
* JSON/XML/ProtoBuf parsing is an incredibly well-solved problem in every language worth writing in.  Don't make your own
* This method has probably resulted in spreading data validation to the wind throughout the business logic of the PR - that's another problem from this list of smells

*Example Questions*:
* Is there a reason we're accessing this value as a raw key from a hash map?
* Can this collection of values we keep extracting from the data be put into a type that we can let the compiler (or type checker) check for us?
* Even if the whole payload can't be typed, can the part this logic works on be pulled out into a type once, at the edge?

"We can't parse the whole thing" (a dynamic schema, unknown fields that must round-trip) is not a reason to keep walking raw data. Extract the slice the logic needs into a type, and leave the rest raw.

---

**Test offerings to the AI Review Bot**
A lot of PR review bots are good at hunting down poor test coverage - and we are trained to iterate on them with our own bots.  After a while, the test suite seems to be littered with all kinds of edges and corners and permutations.  Another way this shows up is tests looking at internal object state - we're not doing full black box testing, but tests written against internal object state (read: private fields) is an abstraction leak that often doesn't validate anything meaningful about behavior.

*What it signals*
One of two things is going on here - either the test coverage is genuinely not good enough (probably because the testing is not systematic or well-structured), or the code being tested is not structured well enough to be easily testable.  If the code under test requires lots of strange and impossible edge cases to validate - that means it contains complexity to handle state that isn't possible.

*Risks*:
* It's hard to verify if a test suite like this is functionally complete/thorough enough.
* The production code has a lot of places where we might encounter unexpected behavior

*Example Questions*:
* Do we reasonably expect the edge case in this test scenario to actually happen?
* There are a lot of edge cases that the tests have to cover here - is there a better way we can structure this to exclude impossible states that we're currently managing?

---

**Duplicated work**
Beyond code duplication, another bad sign is when we see the same work being repeated over the course of a flow without good cause.  It's one thing if we have to fetch a value multiple times as its value changes; it's another to re-parse, re-iterate, re-fetch, and etc.  This is especially bad when the duplicated work crosses a network boundary (i.e. an RPC/Service call).

*What it signals*
This generally indicates that the flow of logic is not linear, or that the linear flow has not been thought of critically - leading to misses on these duplications.  In especially bad cases this can be a signal that the code structure does not consider the flow of logic correctly.

*Risks*:
* The obvious one is wasted work in a practical sense.  Be they CPU cycles, time waiting for I/O, RAM, etc.
* This kind of stuff is really hard to catch in code review and can cause performance regressions in highly unexpected places

*Example Questions*:
* I noticed that we keep running this function that loops over the list looking for something - can we store its value rather than re-calculating every time?
* This function call is an RPC invocation that we call multiple times, is that needed or can we skip the network boundary on at least some (if not all but one) of these?

*Special Note*:
This is not intended to result in throwing a cache at every problem.  You can avoid dual-fetches with one sure, but it doesn't address the duplication smell or the risk that the business logic hasn't been thought through in complete terms.  In fact, caches are rarely the right answer to a problem like this.

---

**Contradictory Comments**
This one is mostly common to AI, but humans do it too: leaving behind comments that are no longer correct.  It's one thing to state context about why code is a certain way - but the more we put our intent in comments, the more likely things are to start drifting.  At some point, the comments contradict what the code is actually doing and this can make it hard for future developers or agents working in the same area of the codebase.

*What it signals*
Usually these happen just because we missed something, or as a leftover from the development process that got left behind; but more perniciously this is a sign that the author potentially didn't understand the full scope/impact of their changes.

*Risks*
* Future developers will not know what we were actually trying to accomplish or if the code or the comment is the durable record of what *should* happen
* Agents often manufacture strong assumptions of intent based on code comments - this brings the risk that agents will be led astray about how we want our code to be behaving

*Example Questions*:
* It looks like this comment is no longer relevant - is there something we missed, or is this just process leftovers?
* This comment says X but the code it applies to does Y - who's right?

*Special Note*
More often than not the fix here is to just delete or update the comment.  It's a smell because it *can* signal larger problems.
