Option Explicit

Dim shell, fileSystem, projectRoot, command, exitCode
Set shell = CreateObject("WScript.Shell")
Set fileSystem = CreateObject("Scripting.FileSystemObject")

projectRoot = fileSystem.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = projectRoot

command = "node.exe ""scripts\open-dayflow-window.mjs"""
exitCode = shell.Run(command, 0, True)

If exitCode <> 0 Then
  Call MsgBox("Dayflow window failed. Check dayflow-window.log and dayflow-background.log.", 16, "Dayflow")
End If
