-- Exports images from Photos via automated GUI manipulation
-- It's an unsavory approach, but no other means of automation seems to yield higher quality edited image exports (so far)
-- Arguments are passed in their order of appearance in the GUI, and expect values exactly matching the UI strings in Photos.app
-- Accepts an individual photo UUID, or an album UUID (use aphex-swift to look up identifiers / UUIDs)

-- How long to wait for each UI element before giving up, so a stall fails with the step's name instead of hanging
property stepTimeoutSeconds : 15

on run { uuid, exportDirectory, photoKind, jpegQuality, tiffBitDepth, colorProfile, photoSize, maxSizeType, maxSizeValue, includeMetadata, includeLocation , fileName, sequentialPrefix, subfolderFormat}

	tell application "System Events"
		set wasRunning to (name of processes) contains "Photos"
	end tell

	-- Whether this run has opened the export dialogs, which it then has to close again if it fails
	set openedExportSheet to false
	-- What the run is doing, so that a failure can say where it happened
	set currentStep to "resetting the selection and view"

	try
		tell application "Photos"
			activate

			-- Reset selection and view
			tell application "System Events"
				tell process "Photos"
					-- The menu bar appears before a freshly launched Photos has populated its menus
					set waitDeadline to (current date) + (my stepTimeoutSeconds)
					repeat while my libraryMenuItem() is missing value
						my failIfPastDeadline(waitDeadline, "the View > Library menu item")
						delay 0.25
					end repeat
					if exists sheet 1 of window 1 then
						error "Photos already has a dialog open. Close it and try again."
					end if
					-- A freshly launched Photos rebuilds its menus, which can take the item away between finding it and clicking it
					set waitDeadline to (current date) + (my stepTimeoutSeconds)
					repeat
						set clicked to false
						try
							click my libraryMenuItem()
							set clicked to true
						on error clickError
							set lastClickError to clickError
						end try
						if clicked then exit repeat
						my failIfPastDeadline(waitDeadline, "a View > Library menu item that stays put (" & lastClickError & ")")
						delay 0.25
					end repeat
					delay 0.1
					click menu item "Deselect All" of menu 1 of menu bar item "Edit" of menu bar 1
				end tell
			end tell

			-- Select photo or album for export by UUID
			-- Photos 12 (macOS 27) leaves Deselect All disabled here, so a UUID that isn't found would
			-- leave the previous selection in place to be exported instead. Count what was found.
			set currentStep to "finding UUID " & uuid
			set foundCount to 0
			set lookupError to ""
			try
				spotlight media item id (uuid)
				set foundCount to 1
			on error photoError number photoErrorNumber
				set lookupError to "as a photo: " & photoError & " (" & photoErrorNumber & ")"
				try
					spotlight album id (uuid)
					set foundCount to count of media items of album id (uuid)
				on error albumError number albumErrorNumber
					set lookupError to lookupError & "; as an album: " & albumError & " (" & albumErrorNumber & ")"
				end try
			end try

			if foundCount is 0 then
				error "No photo or album found with UUID " & uuid & ", or the album is empty. Lookup " & lookupError
			end if
			if (count of selection) is 0 then
				error "Photos showed UUID " & uuid & " but left nothing selected to export."
			end if
		end tell

		-- Store initial state for logging
		set initialFiles to filesInExportDirectory(exportDirectory)

		tell application "System Events"
			tell process "Photos"

				-- Export command
				set currentStep to "opening File > Export"
				set openedExportSheet to true
				click menu item 1 of menu "Export" of menu item "Export" of menu "File" of menu bar item "File" of menu bar 1

				set waitDeadline to (current date) + (my stepTimeoutSeconds)
				repeat until exists sheet 1 of window 1
					my failIfPastDeadline(waitDeadline, "the export options dialog")
					delay 0.1
				end repeat

				-- Set export preferences
				set currentStep to "setting the Photos options of the export dialog"
				tell sheet 1 of window 1
					tell group "Photos"

						-- Ensure the disclosure is open
						if not (exists pop up button "Color Profile:") then
							click UI element 3
							delay 0.5
						end if

						tell pop up button "Photo Kind:"
							if value is not photoKind then
								click
								click menu item photoKind of menu 1
								delay 0.5
							end if
						end tell

						if photoKind is "JPEG" then
							tell pop up button "JPEG Quality:"
								if value is not jpegQuality then
									click
									click menu item jpegQuality of menu 1
									delay 0.5
								end if
							end tell
						end if

						if photoKind is "TIFF" then
							tell checkbox "16 Bit"
								-- Arguments arrive as text, so compare as a number
								if (value as boolean) is not ((tiffBitDepth as integer) is 16) then
									click
								end if
							end tell
						end if

						tell pop up button "Color Profile:"
							if value is not colorProfile then
								click
								click menu item colorProfile of menu 1
								delay 0.5
							end if
						end tell

						tell pop up button "Size:"
							if value is not photoSize then
								click
								click menu item photoSize of menu 1
								delay 0.5
							end if
						end tell

						if photoSize is "Custom" then
							tell group 1

								tell pop up button "Max"
									if value is not maxSizeType then
										click
										click menu item maxSizeType of menu 1
										delay 0.5
									end if
								end tell

								tell text field 1
									if value is not maxSizeValue then
										set value of attribute "AXFocused" to true
										set value of attribute "AXValue" to maxSizeValue as string
										perform action "AXConfirm"
									end if
								end tell

							end tell
						end if

					end tell

					set currentStep to "setting the Info options of the export dialog"
					tell group "Info"
						tell checkbox "Title, Keywords, and Caption"
							if (value as boolean) is not (includeMetadata as boolean) then
								click
							end if
						end tell
						tell checkbox "Location Information"
							if (value as boolean) is not (includeLocation as boolean) then
								click
							end if
						end tell
					end tell

					set currentStep to "setting the File Naming options of the export dialog"
					tell group "File Naming"
						tell pop up button "File Name:"
							if value is not fileName then
								click
								click menu item fileName of menu 1
								delay 0.5
							end if
						end tell
						if fileName is "Sequential" then
							-- why not "Sequential Prefix:"?
							tell text field 1
								if value is not sequentialPrefix then
									set value of attribute "AXFocused" to true
									set value of attribute "AXValue" to sequentialPrefix
									perform action "AXConfirm"
								end if
							end tell
						end if
						tell pop up button "Subfolder Format:"
							if value is not subfolderFormat then
								click
								click menu item subfolderFormat of menu 1
								delay 0.5
							end if
						end tell
					end tell

					set currentStep to "clicking Export in the export dialog"
					delay 0.5
					click button "Export"

				end tell

				-- Set export location
				set currentStep to "choosing the folder in the export folder dialog"
				set waitDeadline to (current date) + (my stepTimeoutSeconds)
				repeat until exists sheet 1 of window 1
					my failIfPastDeadline(waitDeadline, "the export folder dialog")
					delay 0.1
				end repeat

				-- Keystrokes go to whichever app is frontmost, so make sure it's Photos
				set frontmost to true

				tell sheet 1 of window 1
					keystroke "g" using {command down, shift down}
					set waitDeadline to (current date) + (my stepTimeoutSeconds)
					repeat until exists sheet 1
						my failIfPastDeadline(waitDeadline, "the Go to Folder dialog")
						delay 0.1
					end repeat
					tell sheet 1
						keystroke exportDirectory
						key code 76
					end tell
				end tell

				set waitDeadline to (current date) + (my stepTimeoutSeconds)
				repeat while my sheetButton("Export") is missing value
					my failIfPastDeadline(waitDeadline, "the Export button of the export folder dialog")
					delay 0.1
				end repeat

				set currentStep to "clicking Export in the export folder dialog"
				delay 1
				click my sheetButton("Export")

				-- Wait for the export to finish, but allow a few second for the progress indicator to appear
				set currentStep to "waiting for the export to finish"
				set startTime to (current date)
				repeat until (not (exists progress indicator 1 of group 2 of toolbar 1 of window 1)) and ((current date) - startTime) > 2
					delay 0.25
				end repeat

			end tell
		end tell
	on error errorMessage number errorNumber
		-- Leave Photos as it was found, so that a later export doesn't run into this one's dialogs
		try
			if openedExportSheet then
				dismissExportSheets()
			end if
			if not wasRunning then
				quitPhotos()
			end if
		end try
		error "Failed while " & currentStep & ": " & errorMessage number errorNumber
	end try

	-- Clean up
	if not wasRunning then
		quitPhotos()
	end if

	-- Log the exported files
	set currentFiles to filesInExportDirectory(exportDirectory)
	repeat with aFile in currentFiles
		if (initialFiles does not contain aFile) then
			set end of initialFiles to aFile
			log aFile
		end if
	end repeat

end run

-- Handler to get list of files excluding hidden ones
on filesInExportDirectory(exportDirectory)
	return paragraphs of (do shell script "find " & quoted form of exportDirectory & " -type f \\! -name \".*\"")
end filesInExportDirectory

-- Handler to find the menu item that shows the whole library, or missing value until Photos has populated its menus
-- Photos 10 (macOS 15) keeps it under View > Photos, Photos 12 (macOS 27) at the top level of the View menu
on libraryMenuItem()
	tell application "System Events"
		tell process "Photos"
			try
				set viewMenu to menu 1 of menu bar item "View" of menu bar 1
				if exists menu item "Library" of menu 1 of menu item "Photos" of viewMenu then
					return menu item "Library" of menu 1 of menu item "Photos" of viewMenu
				end if
				if exists menu item "Library" of viewMenu then
					return menu item "Library" of viewMenu
				end if
			end try
		end tell
	end tell
	return missing value
end libraryMenuItem

-- Handler to find a button of the dialog in front, or missing value if it has none of that name
-- The folder dialog of macOS 27 keeps its buttons in a split group, the other dialogs keep them at the top level
on sheetButton(buttonName)
	tell application "System Events"
		tell process "Photos"
			try
				if exists button buttonName of sheet 1 of window 1 then
					return button buttonName of sheet 1 of window 1
				end if
				if exists button buttonName of splitter group 1 of sheet 1 of window 1 then
					return button buttonName of splitter group 1 of sheet 1 of window 1
				end if
			end try
		end tell
	end tell
	return missing value
end sheetButton

-- Handler to close the export dialogs that a failed export left open
on dismissExportSheets()
	tell application "System Events"
		tell process "Photos"
			-- A pop up menu that is still open has to be closed first. Photos answers nothing else
			-- while it waits for a choice, not even once the dialog under the menu is gone.
			try
				repeat with popUp in (every pop up button of group "Photos" of sheet 1 of window 1)
					if exists menu 1 of popUp then
						perform action "AXCancel" of menu 1 of popUp
						delay 0.5
					end if
				end repeat
			end try
			-- Cancelling a dialog takes any dialog on top of it along
			repeat 3 times
				if not (exists sheet 1 of window 1) then exit repeat
				try
					click my sheetButton("Cancel")
				end try
				delay 0.5
			end repeat
		end tell
	end tell
end dismissExportSheets

-- Handler to quit Photos and wait until it's gone, so a following run doesn't drive a Photos that is still shutting down
on quitPhotos()
	tell application "Photos" to quit
	set waitDeadline to (current date) + stepTimeoutSeconds
	repeat while application "Photos" is running
		failIfPastDeadline(waitDeadline, "Photos to quit")
		delay 0.25
	end repeat
end quitPhotos

-- Handler to abort the export once a UI wait has run past its deadline
on failIfPastDeadline(waitDeadline, stepDescription)
	if (current date) > waitDeadline then
		error "Timed out after " & stepTimeoutSeconds & " seconds waiting for " & stepDescription & "."
	end if
end failIfPastDeadline
