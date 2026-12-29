# Inside Covex Test

Start from [Home](home.png) in **Local simulation**. The views below use public examples and synthetic projects from an isolated Chromium rehearsal. Each image is an unedited capture at a desktop width of 1,440 CSS pixels.

## Build a rule you can check again

The first check confirms that the rule accepts seven. The second catches a rule that also accepts eight. **Step through the stack** shows how each instruction changes the values during a run.

![Build showing the 7 OpEqual rule, assembled bytes 5787 and saved checks allowing 7 and refusing 8](build.png)

Change the rule to `8 OpEqual`. The previous compilation clears as soon as the source changes. Compile again and rerun the saved checks. Both expectations now disagree with the rule. Restore `7 OpEqual` and compile again to return to the original behavior.

## Edit the page a participant will see

In **Design**, use **Arrange and edit** to select a heading or control. Edit the text and accessible label separately. Leave a style field blank to inherit the page style. Choose **Apply changes**, then run the preview to see the result.

![Edit element dialog showing a subheading, an accessible label field and controls for type, color and spacing](design.png)

The preview uses `index.html`, `style.css` and `app.js`. Switch from **Fit panel** to a maximum width of 320, 390 or 768 pixels to check line breaks and control placement. Extra files remain in the project export.

## Read the script one instruction at a time

In **Lab**, open **Script** and choose **Script example**. Select **Decode script**. The first byte, `02`, introduces two data bytes. The next instruction starts at offset three. Counting the data as instructions would give a misleading result.

![Light mode in the Lab with a script input, examples and an explanation of how the decoder handles data](lab.png)

The decoder reads the layout without executing the script. The [Lab guide](../protocol-lab.md) explains what a separate native comparison can establish and what remains unverified.

[Return to Covex Test](../../README.md)
