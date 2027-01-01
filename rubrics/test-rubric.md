A lot of testing is theater.  We write tests because the coverage bot told us to, because TDD made us feel virtuous, or because a reviewer (human or otherwise) wouldn't stop asking - and at the end we have a wall of green checkmarks that nobody can explain the meaning of.  The suite passes.  Great.  Would it have failed if the code was wrong?

Unit tests of well-structured, well-written code should be super boring like 90% of the time.  Build some real data, tell the neighbors how to behave, call the thing, check what came out.  When a test is interesting to read that is rarely the test's fault - it usually means the code underneath is making us work harder than we should have to.

I also don't want black box testing at the unit layer.  A unit test is written by somebody who has read the code, against the layer that code lives in, with the adjacent layers mocked out.  Black box testing at the unit level is more a statement of your ability to cleanly model a contract than it is one of the correctness of your underlying code.  You get true black box testing when you do integration tests, and those are a different rubric for a different day.

Same as with production code, I can't get into the details like a computer does, so I review tests by "smell".  The fun part about test smells is that a lot of them aren't about the tests at all - they are the code underneath telling on itself.

A good set of unit tests has a few key characteristics that I find nearly non-negotiable (same caveat as always: nothing is absolute, these may be okay to bend if we go into it knowing the risks and clear minded).
* It's boring.  Each test builds its data, sets up its neighbors, calls one thing and checks the result.  I can read any single test top to bottom without opening another file.
* It stays in its layer.  We test the layer we're in, we mock the *behavior* of the adjacent layers, and we do not mock *data*.
* Every line of code that matters is covered - no excuses - and nobody had to twist themselves in knots to get there.  Every branch is the goal too, but we don't need to be pedantic about it.  Code that matters is business logic ideally, but really it's anything that isn't plumbing (unless the plumbing is the point) or scaffolding.
* The assertions are useful: if you broke the code or the data under test, the assertion set would fail somewhere.
* It's *systematic* and well-organized.  The tests for a piece of code are where I'd expect to find them, and they walk through what it does in an order I can follow.

The smells below each point at something bigger (though sometimes it really is just a test that needs fixing).

**Twisted in knots**
The test had to do something unnatural to reach the code it's testing.  Patching a private.  Mocking the thing two layers away because the thing next door can't be swapped out.  Building state that could never exist in real life just to reach a branch.  Forty lines of setup for one line of assertion.  The tell is that the test is harder to read than the code it tests.

*What it signals*:
This is almost never a test problem.  The code under test is doing two jobs, or building its own dependencies instead of being handed them, or carrying a branch for state that can't happen.  Friction in the test is the code's structure showing through.

*Risks*:
* The knot gets a green checkmark, and now the bad structure has been blessed by the test suite
* A test that reaches into internals breaks on every refactor, even when behavior didn't change.  After the third time people stop trusting failures
* Knots get copied.  The next test in the file will start from this one

*Example Questions*:
* What would this function have to look like for this test to be five lines?
* This branch can't be reached with data that could actually exist - should the branch exist at all?
* We're patching a private to get at this logic.  Is that logic its own concern that deserves its own unit?
* We had to mock something that isn't a direct neighbor - why can't the neighbor be swapped out?

*Special Note*:
The answer to friction is never a cleverer test.  Friction is a finding against the code and it goes back to whoever wrote the code.  If you are writing the tests and you hit a knot: stop, show the knot you would have had to write, and say where in the code it comes from.  Do not write it and move on.

---

**Mocking the data**
We mock behavior, we do not mock data.  A neighbor's behavior is something this test doesn't own, so we script it.  Data is just data - build the real thing.  This smell shows up as a mock object standing in for a record, a hand-rolled dict that kinda looks like the payload, or a magic mock that happily says yes to any attribute you ask it for.

*What it signals*:
Sometimes it's just laziness.  The more interesting case is when the real data is too hard to build: it needs a database to make one, the constructor has side effects, or there are thirty required fields and the test cares about two.  That's a modeling problem in the code, and the mock is covering for it.

*Risks*:
* Fake data accepts anything.  A misspelled field, the wrong type, an attribute we deleted last week - the test stays green through all of it
* Whatever validation the real type does never runs against the test's data, so the test can be exercising a state the real system would have rejected at the door

*Example Questions*:
* Can we build a real one of these here?  If not, why is it so hard to build?
* This mock returns another mock - what does the real call actually return?
* Would this test still pass if we renamed the field it's reading?

---

**Wandering out of your layer**
The test says it's for one layer but it's running real code from the layer next door, or asserting on something that happens two layers down, or poking only the top-level entry point and treating everything beneath it as one big box.  That last one is black box testing wearing a unit test costume.

*What it signals*:
Either the boundaries in the code aren't clear enough to tell where the layer ends (hello, leaking abstractions), or the test was written from the outside by somebody who didn't read the code.

*Risks*:
* When it fails it doesn't tell you where.  You get to go find out
* The same logic gets tested once per caller, and a change to the neighbor breaks tests for code that didn't change
* You end up with something too mocked to be an integration test and too wide to be a unit test.  It has the costs of both and the confidence of neither

*Example Questions*:
* Which layer is this test for?
* If the neighbor changed how it works on the inside, would this test break?
* Isn't this already covered by the neighbor's own tests?

*Special Note*:
Asserting that a neighbor was called, and with what, is completely fine - that call is a decision this layer made and often it's the whole point of the test.  The smell is real neighbor code running, or assertions about what the neighbor did with the call afterwards.

---

**Assertions that can't lose**
A useful assertion set works such that if you broke the code or the data under test, the assertion set would fail somewhere.  This smell is the opposite: assertions that pass no matter what the code does.  Asserting that nothing blew up.  Asserting that the value we told the mock to return did in fact come back.  `is not None`.  An expected value computed with the same logic as the code it's checking.  Asserting a neighbor was called without caring what it was called with.

*What it signals*:
The test was written to cover lines rather than to validate behavior.  Or, less charitably to the code: the author couldn't tell what the code is supposed to decide, which means the key decisions aren't easy to spot.

*Risks*:
* This is worse than no test.  No test at least looks like no test
* The coverage number is now lying to us, and every other check that leans on it is lying too

*Example Questions*:
* If I flipped this conditional, which assertion fails?
* If I changed this input value, would anything in the test notice?
* This expected value is built the same way the code builds it - what is it proving?
* We check that the neighbor was called.  Does it matter what we passed it?

*Special Note*:
This is a way of reading, not a procedure.  Reason through "what breaks if I break this" for each decision the code makes - do not go mutating code and re-running the suite to find out.

---

**Chasing the number**
In every bit of code that matters the line coverage should be 100%, no excuses.  Branch coverage has the same goal with a little more grace.  Both are an outcome of testing systematically - it is not the goal.  This smell is what you get when it becomes the goal: tests that exist to turn one line green, permutation explosions, edge cases nobody believes in, and dutiful tests of getters and framework glue to pad the percentage.

*What it signals*:
One of two things.  Either the testing isn't systematic, so the holes are getting filled one at a time as the report complains about them.  Or the code has branches for state that isn't possible, and the tests are faithfully following it there.

*Risks*:
* It's hard to verify whether a suite like this is actually complete - the number says yes and that's all anybody knows
* Every test is something we maintain.  Fifty of them guarding nothing is fifty things to fix on the next refactor

*Example Questions*:
* What behavior is this test named for?
* Do we reasonably expect the edge case in this test to actually happen?
* Is this code that matters?  If not, why are we testing it - and if so, why did it take this many cases?

*Special Note*:
A line that can only be covered with an impossible input is not a coverage gap, it's a knot (see **Twisted in knots**).  The fix is in the code.

---

**Exciting tests**
Tests are supposed to be boring, and these aren't.  Loops and conditionals in the test body.  A pyramid of helpers and fixtures you have to climb to find out what the data actually is.  A base test class.  Parametrization so clever that the cases need their own `if` statements.  If a test has logic in it, who's testing the test?

*What it signals*:
Sometimes it's just DRY for its own sake, applied to the one place where a little repetition is a feature.  Other times the code under test takes so many combinations of input that the tests needed machinery to keep up - and that one is about the code.

*Risks*:
* A bug in the test's logic makes it pass for the wrong reason, and nobody is going to find it
* A failing test can't be read on its own.  You have to go reconstruct what it built before you can start on why it broke
* Reviewers skim clever tests.  I know I do

*Example Questions*:
* Can I read this test top to bottom without opening another file?
* What is this `if` in the test deciding?  Should that be two tests?
* Where does the data in this test actually come from?

*Special Note*:
A table of plain cases run through the same three lines is boring, and boring is good.  The smell starts when the rows need logic of their own.

---

**Waiting on the clock**
The test depends on time actually passing.  A `sleep` so the background thing can finish.  Polling until something shows up.  Asserting that a timestamp is "about now".  A test that passes on my laptop and fails on a busy CI runner (or at midnight, or on the last day of the month).

*What it signals*:
The code reaches out and grabs the time for itself instead of being handed it, or the test is waiting on behavior it doesn't control when it should have been mocking that behavior.  If we're waiting for time to pass so we can check that something out of our control happened - why isn't that something mocked?

*Risks*:
* Every one of these waits gets paid on every CI pass for the rest of eternity
* Timing is a guess.  Guess short and the test flakes, guess long and see the bullet above
* A flaky test teaches everybody to hit re-run, and then the real failures get re-run too

*Example Questions*:
* Where does this code get the time from?  Can we hand it in?
* What are we waiting for here, and why isn't it mocked?
* Would this test still pass if the machine running it was having a bad day?

*Special Note*:
Always inject time.  A clock that gets passed in so a test can set it is the one piece of "code for the sake of tests" I can palate (see **Code that only the tests use**).

---

**Code that only the tests use**
Production code that exists solely to make a test work.  A function made public so the test can call it.  A `reset()` or a `for_testing` flag.  A parameter nobody passes outside of the test suite.  A getter added so an assertion has something to look at.

*What it signals*:
Somebody hit friction and solved it by drilling a hole in the code instead of fixing its shape (see **Twisted in knots**).  If the logic is worth reaching directly then it is probably its own concern, and it should live somewhere it can be reached honestly.

*Risks*:
* It's surface area we have to maintain, and it does nothing for anybody in production
* Sooner or later something that isn't a test calls it
* The test now validates a path that real callers never take

*Example Questions*:
* Who calls this besides the tests?
* Is this public only for the sake of testing?  If so, is the concern separate enough to be in its own module/file?
* If we deleted this, what would the test have to do instead - and what does that tell us about the code?

*Special Note*:
Handing a dependency in instead of building it internally doesn't count - that's just good structure, and it has a real caller.  Time is the one exception I'll make for something only a test would ever swap out.

---

**Asserting behavior that isn't yours**
The test is making sure that somebody else's code behaves.  Checking that the ORM really does save the record.  That the validation library rejects a bad e-mail address.  That the framework routes the URL to the handler we registered.  That the standard library can still sort a list.  Writing tests to make sure that someone else's code behaves is not unit testing, it's regression testing - and the same thing goes for testing the framework itself.

*What it signals*:
Usually the code under test is so thin that there is nothing of ours in it to assert, so the test reached for whatever was nearby (that's plumbing, and it probably didn't need the test in the first place).  Other times we just don't trust the dependency, which is a conversation to have about the dependency.

*Risks*:
* It looks like coverage of our code, and it isn't
* The test breaks when they ship a release, and stays green when we break something
* That code already has its own tests and its own maintainers.  We just signed up to maintain a worse copy

*Example Questions*:
* Whose behavior is this assertion about?
* If this test failed, would the fix be in our code?
* What decision did *we* make here that this test would catch us getting wrong?

*Special Note*:
How we *use* somebody else's code is ours - what we hand it, how we configure it, and what we do with what comes back.  Assert on that all day long.
