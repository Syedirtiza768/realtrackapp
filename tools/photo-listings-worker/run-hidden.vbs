' Runs "<node> <script>" without a window and waits, so Task Scheduler sees it running.
Set shell = CreateObject("WScript.Shell")
WScript.Quit shell.Run("""" & WScript.Arguments(0) & """ """ & WScript.Arguments(1) & """", 0, True)
